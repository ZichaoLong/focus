package org.focus.mobile;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

/** JDK checks for the same transport and bootstrap policy used by the APK. */
public final class SshTransportTest {
    private static void expect(boolean value) {
        if (!value) throw new AssertionError();
    }

    private static void links() {
        String token = "fwt1." + "aZ-0_".repeat(8) + "xyz";
        String suffix = "/#token=" + token;
        for (String host : new String[] {"127.0.0.1", "localhost", "[::1]"}) {
            SshTarget.Link link = new SshTarget.Link("http://" + host + ":8766" + suffix);
            expect(link.port == 8766 && token.equals(link.token));
            expect(link.remote.equals(host.equals("[::1]") ? "::1" : host));
        }
        for (String text : new String[] {
            "http://example.org" + suffix, "https://127.0.0.1" + suffix, "http://user@localhost" + suffix,
            "http://127.0.0.1:0" + suffix, "http://127.0.0.1:65536" + suffix, "http://localhost/path" + suffix,
            "http://localhost/?" + suffix, "http://localhost" + suffix + "&x", "http://localhost/#token=" + "a".repeat(43),
            "http://localhost/%" + suffix, token
        }) {
            try { new SshTarget.Link(text); throw new AssertionError(); }
            catch (IllegalArgumentException rejected) { expect(!rejected.getMessage().contains(token)); }
        }
        SshTarget target = new SshTarget("[2001:db8::1]",22,"user","127.0.0.1",8766);
        expect(target.host.equals("2001:db8::1"));
        for (String host : new String[]{"", "example.org:22", "ssh://example.org", "user@example.org", "host\nother"}) {
            try { new SshTarget(host,22,"user","localhost",80); throw new AssertionError(); }
            catch (IllegalArgumentException expected) {}
        }
        try { new SshTarget("host",22,"user","remote",80); throw new AssertionError(); }
        catch (IllegalArgumentException expected) {}
    }

    private static String cookie(String response) throws Exception {
        return SshBootstrap.readCookie(new ByteArrayInputStream((response + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII)));
    }

    private static void cookies() throws Exception {
        String head = "HTTP/1.1 200 OK\r\nSet-Cookie: ";
        String value = "focus_web_session_example-1=" + "A".repeat(43);
        String response = head + value + "; HttpOnly; Max-Age=3600; Path=/; SameSite=Strict";
        expect(cookie(response).equals(value + "; Max-Age=3600; Path=/; HttpOnly; SameSite=Strict"));
        for (String bad : new String[] {
            response.replace("200", "302"), response.replace("focus_web_session_", "unrelated_"),
            response.replace("Strict", "None"), response.replace("HttpOnly; ", ""), response.replace("3600", "0"),
            response + "; Domain=localhost", response + "\r\nSet-Cookie: " + value,
            "HTTP/1.1 200 OK", "HTTP/1.1 200 OK\r\nX: " + "x".repeat(16384)
        }) {
            try { cookie(bad); throw new AssertionError(); }
            catch (IOException expected) {}
        }
        for (int status : new int[]{401,403}) {
            try { cookie("HTTP/1.1 " + status + " denied"); throw new AssertionError(); }
            catch (SshTransport.Rejected expected) {}
        }
    }

    private static void key(String type, String password) throws Exception {
        Path directory = Files.createTempDirectory("focus-ssh-test");
        Path file = directory.resolve("test-key");
        try {
            expect(new ProcessBuilder("ssh-keygen","-q","-t",type,"-f",file.toString(),"-N",password)
                .inheritIO().start().waitFor() == 0);
            if (!password.isEmpty()) {
                try { SshTransport.identity(Files.readAllBytes(file),new byte[]{1}); throw new AssertionError(); }
                catch (SshTransport.Rejected expected) {}
            }
            byte[] data = Files.readAllBytes(file);
            byte[] pass = password.getBytes(StandardCharsets.UTF_8);
            SshTransport.identity(data,pass).getIdentityRepository().removeAll();
            expect(Arrays.equals(data,new byte[data.length]) && Arrays.equals(pass,new byte[pass.length]));
        } finally {
            Files.deleteIfExists(file);
            Files.deleteIfExists(directory.resolve("test-key.pub"));
            Files.delete(directory);
        }
    }

    public static void main(String[] args) throws Exception {
        links();
        cookies();
        try (ServerSocket socket = SshTransport.reserve(0)) {
            expect(socket.getInetAddress().getHostAddress().equals("127.0.0.1"));
            try (ServerSocket collision = SshTransport.reserve(socket.getLocalPort())) {
                throw new AssertionError(collision);
            } catch (IOException expected) {}
        }
        key("ed25519","temporary test passphrase");
        key("rsa","");
    }
}
