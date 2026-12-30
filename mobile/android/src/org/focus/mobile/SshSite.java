package org.focus.mobile;

import android.content.Context;
import android.util.AtomicFile;
import java.io.File;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/** Public entry metadata is separate from the Keystore-sealed login. */
final class SshSite {
    final String id, origin, pin;
    final SshTarget target;
    final int local;

    static boolean enabled(JSONObject site) { return site.has("ssh"); }

    SshSite(JSONObject site) throws JSONException {
        id = UUID.fromString(site.getString("id")).toString();
        origin = Site.entry(site.getString("origin"));
        local = SshTarget.port(URI.create(origin).getPort());
        if (!origin.equals("http://127.0.0.1:" + local)) throw new IllegalArgumentException();
        JSONObject meta = site.getJSONObject("ssh");
        pin = meta.getString("pin");
        if (!pin.matches("SHA256:[A-Za-z0-9+/]{43}")) throw new IllegalArgumentException();
        target = new SshTarget(meta.getString("host"), meta.getInt("port"), meta.getString("user"),
            meta.getString("remote"), meta.getInt("web"));
    }

    static JSONObject entry(String name, SshTarget t, String pin, String id, int local) throws JSONException {
        JSONObject ssh = new JSONObject().put("host", t.host).put("port", t.sshPort).put("user", t.user)
            .put("remote", t.remote).put("web", t.webPort).put("pin", pin);
        return new JSONObject().put("name", name).put("id", id).put("ssh", ssh)
            .put("origin", "http://127.0.0.1:" + local);
    }

    static String description(JSONObject site) {
        if (!enabled(site)) return site.optString("origin");
        JSONObject info = site.optJSONObject("ssh");
        return info == null ? "SSH" : "SSH · " + info.optString("user") + "@" + info.optString("host")
            + " · Focus " + info.optInt("web");
    }

    private static AtomicFile file(Context ctx, String id) {
        return new AtomicFile(new File(ctx.getNoBackupFilesDir(), "ssh-" + UUID.fromString(id)));
    }

    private String binding() { return "ssh/1/" + id + "/" + origin + "/" + target.binding() + "/" + pin; }

    JSONObject credentials(Context ctx) throws SshTransport.Rejected {
        try {
            JSONObject data = BasicVault.open(file(ctx,id), binding());
            if (data != null && data.has("key") && data.has("pass") && data.has("token")) return data;
        } catch (Exception unavailable) { /* Do not forward provider errors. */ }
        throw new SshTransport.Rejected("已保存的 SSH 凭据不可用，请编辑实例并重新导入。");
    }

    void store(Context ctx, JSONObject secrets) throws Exception {
        BasicVault.seal(file(ctx,id), binding(), secrets);
    }

    static void erase(Context ctx, String id) { file(ctx,id).delete(); }

    static void login(SshTransport tunnel, String pin, JSONObject credentials) throws Exception {
        tunnel.connect(pin, Base64.getDecoder().decode(credentials.getString("key")),
            credentials.getString("pass").getBytes(StandardCharsets.UTF_8));
    }
}
