package org.focus.mobile;

import com.jcraft.jsch.Channel;
import com.jcraft.jsch.JSchException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** Only the SSH channel sees the reusable secret. No URL, HTTP proxy or redirect handling. */
final class SshBootstrap {
    private static final ScheduledExecutorService deadlines = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "focus-bootstrap-deadline");
        t.setDaemon(true);
        return t;
    });
    private static final Pattern SESSION = Pattern.compile("focus_web_session_[a-z0-9][a-z0-9._-]{0,63}=[a-zA-Z0-9_-]{43}");

    static String exchange(SshTransport tunnel, int local, String token, String cookies)
            throws IOException, SshTransport.Rejected {
        if (!token.matches("fwt1\\.[A-Za-z0-9_-]{43}")) throw new SshTransport.Rejected("需要有效的 Focus 协作者链接。");
        String host = "127.0.0.1:" + SshTarget.port(local);
        String payload = "{\"token\":\"" + token + "\"}";
        StringBuilder headers = new StringBuilder();
        if (cookies != null) {
            for (String cookie : cookies.split(";")) {
                if (SESSION.matcher(cookie.trim()).matches()) {
                    if (headers.length() > 0) headers.append("; ");
                    headers.append(cookie.trim());
                }
            }
        }
        String request = "POST /api/auth/bootstrap HTTP/1.1\r\nHost: " + host
            + "\r\nOrigin: http://" + host + "\r\nContent-Type: application/json\r\nConnection: close\r\n"
            + (headers.length() == 0 ? "" : "Cookie: " + headers + "\r\n")
            + "Content-Length: " + payload.length() + "\r\n\r\n" + payload;
        try {
            Channel ch = tunnel.channel();
            ScheduledFuture<?> timer = deadlines.schedule(ch::disconnect, 15, TimeUnit.SECONDS);
            try {
                InputStream in = ch.getInputStream();
                OutputStream out = ch.getOutputStream();
                ch.connect(10000);
                out.write(request.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return readCookie(in);
            } finally {
                timer.cancel(false);
                ch.disconnect();
            }
        } catch (JSchException unavailable) {
            throw new IOException("SSH forwarding unavailable");
        }
    }

    static String readCookie(InputStream input) throws IOException, SshTransport.Rejected {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        int tail = 0;
        while (tail != 0x0d0a0d0a) {
            int b = input.read();
            if (b < 0 || bytes.size() >= 16384) throw new IOException();
            bytes.write(b);
            tail = (tail << 8) | b;
        }
        String[] parts = bytes.toString("US-ASCII").split("\r\n");
        if (parts.length == 0) throw new IOException();
        if (parts[0].matches("HTTP/1\\.[01] (401|403)( .*)?"))
            throw new SshTransport.Rejected("Focus 已拒绝登录，请核对入口和协作者链接是否有效。");
        if (!parts[0].matches("HTTP/1\\.[01] 200( .*)?")) throw new IOException();
        String cookie = null;
        for (String line : parts) {
            if (!line.regionMatches(true, 0, "Set-Cookie:", 0, 11)) continue;
            String value = line.substring(11).trim();
            String[] fields = value.split("; *");
            if (cookie != null || fields.length == 0 || !SESSION.matcher(fields[0]).matches()) throw new IOException();
            boolean httpOnly = false, strict = false, root = false;
            String age = null;
            for (int i = 1; i < fields.length; i++) {
                String field = fields[i].toLowerCase(Locale.ROOT);
                if (field.equals("httponly")) httpOnly = true;
                else if (field.equals("samesite=strict")) strict = true;
                else if (field.equals("path=/")) root = true;
                else if (field.matches("max-age=[1-9][0-9]{0,9}")) age = field.substring(8);
                else throw new IOException();
            }
            if (!httpOnly || !strict || !root || age == null) throw new IOException();
            cookie = fields[0] + "; Max-Age=" + age + "; Path=/; HttpOnly; SameSite=Strict";
        }
        if (cookie == null) throw new IOException();
        return cookie;
    }
}
