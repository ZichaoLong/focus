package org.focus.mobile;

import java.net.URI;
import java.util.Locale;

/** The SSH login and one remote loopback listener. No shell, SOCKS or arbitrary destination. */
final class SshTarget {
    final String host, user, remote;
    final int sshPort, webPort;

    SshTarget(String host, int sshPort, String user, String remote, int webPort) {
        this.host = hostname(host);
        this.user = user;
        if (user.isEmpty() || user.length() > 128 || user.matches("(?s).*[@/\\s\\p{C}].*"))
            throw new IllegalArgumentException("请输入 SSH 用户名");
        this.sshPort = port(sshPort);
        this.remote = loopback(remote);
        this.webPort = port(webPort);
    }

    private static String hostname(String name) {
        String literal = name.toLowerCase(Locale.ROOT);
        if (literal.startsWith("[") && literal.endsWith("]"))
            literal = literal.substring(1, literal.length()-1);
        boolean ipv6 = literal.indexOf(':') >= 0;
        if (literal.length() <= 253 && literal.matches(ipv6 ? "[0-9a-f:.]+" : "[a-z0-9.-]+")) {
            try {
                URI uri = URI.create("ssh://" + (ipv6 ? "[" + literal + "]" : literal));
                if (uri.getHost() != null) return literal;
            } catch (IllegalArgumentException invalid) { /* Report a field error below. */ }
        }
        throw new IllegalArgumentException("请填写 SSH 主机名或 IP，不含协议和端口");
    }

    static int port(int number) {
        if (number < 1 || number > 65535) throw new IllegalArgumentException("端口须为 1 到 65535");
        return number;
    }

    private static String loopback(String address) {
        if ("[::1]".equals(address) || "::1".equals(address)) return "::1";
        if ("127.0.0.1".equals(address) || "localhost".equals(address)) return address;
        throw new IllegalArgumentException("只允许转发部署机回环地址");
    }

    String binding() { return user + "@" + host + ":" + sshPort + "/" + remote + ":" + webPort; }

    static final class Link {
        final String remote, token;
        final int port;
        Link(String text) {
            URI uri;
            try { uri = URI.create(text.trim()); }
            catch (IllegalArgumentException invalid) { throw invalidLink(); }
            String fragment = uri.getRawFragment();
            if (!"http".equals(uri.getScheme()) || uri.getRawUserInfo() != null
                    || !"/".equals(uri.getRawPath()) || uri.getRawQuery() != null
                    || fragment == null || !fragment.matches("token=fwt1\\.[A-Za-z0-9_-]{43}"))
                throw invalidLink();
            remote = loopback(uri.getHost());
            port = uri.getPort() < 0 ? 80 : port(uri.getPort());
            token = fragment.substring("token=".length());
        }

        private static IllegalArgumentException invalidLink() {
            return new IllegalArgumentException("需要 web token create 签发的完整协作者链接");
        }
    }
}
