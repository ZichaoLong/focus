package org.focus.mobile;

import com.jcraft.jsch.Channel;
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchAlgoNegoFailException;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.JSchHostKeyException;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.UserInfo;
import java.io.Closeable;
import java.io.FilterInputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicBoolean;

/** Keep the same listener for the lifetime of the WebView, even without an SSH session. */
final class SshTransport implements Closeable {
    static final class Rejected extends Exception {
        final String fingerprint;
        Rejected(String message) { this(message, ""); }
        Rejected(String message, String fingerprint) { super(message); this.fingerprint = fingerprint; }
    }

    private static final class HostPin implements HostKeyRepository {
        private final String expected;
        String observed;
        HostPin(String expected) { this.expected = expected; }
        @Override public int check(String name, byte[] key) {
            try {
                observed = "SHA256:" + Base64.getEncoder().withoutPadding()
                    .encodeToString(MessageDigest.getInstance("SHA-256").digest(key));
            } catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
            if (expected.isEmpty()) return NOT_INCLUDED;
            return expected.equals(observed) ? OK : CHANGED;
        }
        @Override public void add(HostKey key, UserInfo user) { throw new UnsupportedOperationException(); }
        @Override public void remove(String host, String type) { throw new UnsupportedOperationException(); }
        @Override public void remove(String host, String type, byte[] key) { throw new UnsupportedOperationException(); }
        @Override public String getKnownHostsRepositoryID() { return "Focus"; }
        @Override public HostKey[] getHostKey() { return new HostKey[0]; }
        @Override public HostKey[] getHostKey(String name, String type) { return getHostKey(); }
    }

    private final SshTarget target;
    private final ServerSocket listener;
    private final Semaphore slots = new Semaphore(24);
    private volatile Session active;
    private volatile boolean closed;

    static ServerSocket reserve(int port) throws IOException {
        ServerSocket server = new ServerSocket();
        try {
            server.setReuseAddress(true); // Permit rebinding after TIME_WAIT, never share a listener.
            server.bind(new InetSocketAddress("127.0.0.1", port), 16);
            return server;
        } catch (IOException error) {
            server.close();
            throw error;
        }
    }

    SshTransport(SshTarget target, int port) throws IOException {
        this.target = target;
        // The editor probes direct-tcpip without opening any local port.
        listener = port == 0 ? null : reserve(port);
        if (listener == null) return;
        Thread accept = new Thread(this::accept, "focus-ssh-loopback");
        accept.setDaemon(true);
        accept.start();
    }

    static JSch identity(byte[] key, byte[] passphrase) throws Rejected {
        JSch client = new JSch();
        try {
            client.addIdentity("Focus", key, null, passphrase);
            if (!client.getIdentityRepository().getIdentities().firstElement().isEncrypted()) return client;
        } catch (JSchException | RuntimeException invalid) {
            // Provider messages may contain key content. Only expose the fixed diagnostic.
        } finally {
            Arrays.fill(key, (byte)0);
            Arrays.fill(passphrase, (byte)0);
        }
        client.getIdentityRepository().removeAll();
        throw new Rejected("无法读取私钥，请检查私钥格式和口令。");
    }

    // Only the owning worker connects. Closing a view can cancel it from another thread.
    void connect(String pin, byte[] key, byte[] passphrase) throws IOException, Rejected {
        JSch client = identity(key, passphrase);
        HostPin trust = new HostPin(pin);
        client.setHostKeyRepository(trust);
        Session next = null;
        try {
            if (closed) throw new IOException();
            next = client.getSession(target.user, target.host, target.sshPort);
            next.setConfig("StrictHostKeyChecking", "yes");
            next.setConfig("PreferredAuthentications", "publickey");
            next.setConfig("server_host_key", "ssh-ed25519,ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,ecdsa-sha2-nistp521,rsa-sha2-512,rsa-sha2-256");
            next.setServerAliveInterval(15000);
            next.setServerAliveCountMax(2);
            next.connect(12000);
            if (pin.isEmpty() || !pin.equals(trust.observed)) throw new Rejected("无法核验 SSH 主机。");
            synchronized (this) {
                if (closed) throw new IOException();
                active = next;
                next = null;
            }
        } catch (JSchException error) {
            if (trust.observed != null && !pin.equals(trust.observed))
                throw new Rejected(pin.isEmpty() ? "首次连接，请与部署者核对指纹。" : "SSH 主机指纹已变化，已停止连接。",
                    trust.observed);
            if (error instanceof JSchHostKeyException || error instanceof JSchAlgoNegoFailException)
                throw new Rejected("SSH 主机校验或算法协商失败，请核对服务器配置。");
            if (String.valueOf(error.getMessage()).startsWith("Auth "))
                throw new Rejected("SSH 公钥登录失败，请检查用户名和私钥。");
            throw new IOException("SSH connection unavailable");
        } finally {
            if (next != null) next.disconnect();
            client.getIdentityRepository().removeAll();
        }
    }

    boolean connected() {
        Session s = active;
        return !closed && s != null && s.isConnected();
    }

    Channel channel() throws JSchException {
        Session s = active;
        if (closed || s == null || !s.isConnected()) throw new JSchException("Disconnected");
        return s.getStreamForwarder(target.remote, target.webPort);
    }

    private void accept() {
        while (!closed) {
            Socket peer;
            try { peer = listener.accept(); }
            catch (IOException stopped) { return; }
            try {
                if (connected() && slots.tryAcquire()) {
                    AtomicBoolean released = new AtomicBoolean();
                    try {
                        peer.setTcpNoDelay(true);
                        Channel forward = channel();
                        forward.setInputStream(new FilterInputStream(peer.getInputStream()) {
                            @Override public void close() throws IOException {
                                if (released.compareAndSet(false,true)) slots.release();
                                super.close();
                            }
                        });
                        forward.setOutputStream(peer.getOutputStream());
                        forward.connect(10000);
                        continue;
                    } catch (JSchException | IOException | RuntimeException failure) {
                        // JSch may already have closed its input on a failed channel open.
                        if (released.compareAndSet(false,true)) slots.release();
                    }
                }
                peer.close();
            } catch (IOException ignored) { /* Peer left. */ }
        }
    }

    synchronized Session detach() {
        Session previous = active;
        active = null;
        return previous;
    }

    Session stop() {
        closed = true;
        if (listener != null) try { listener.close(); } catch (IOException ignored) {}
        return detach();
    }

    @Override public void close() {
        Session previous = stop();
        if (previous != null) previous.disconnect();
    }
}
