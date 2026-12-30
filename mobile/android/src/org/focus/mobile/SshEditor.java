package org.focus.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.View;
import android.view.WindowManager;
import android.widget.*;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.ServerSocket;
import java.util.Arrays;
import java.util.Base64;
import java.util.UUID;
import org.json.*;

/** Credentials stay inside this dialog and the private vault, never in the activity intent. */
final class SshEditor {
    static final int PICK_KEY = 72;
    interface Save { boolean save(JSONObject entry); }
    private final Activity owner;
    private final ManagerStyle style;
    private final SshSite old;
    private final JSONArray sites;
    private final Save save;
    private final LinearLayout form;
    private final EditText name, host, port, user, pass, web, link;
    private final Button choose;
    private final TextView message;
    private final AlertDialog dialog;
    private Uri source;

    SshEditor(Activity activity, ManagerStyle ui, JSONArray sites, JSONObject entry, Save save, Runnable dismissed) throws JSONException {
        owner = activity; style = ui; this.save = save; this.sites = sites;
        old = SshSite.enabled(entry) ? new SshSite(entry) : null;
        form = Views.column(owner); ui.pad(form,22,10);
        name = field("实例名称", "名称", entry.optString("name"));
        host = field("SSH 主机", "主机名或 IP", old == null ? "" : old.target.host);
        port = field("SSH 端口", "22", old == null ? "22" : String.valueOf(old.target.sshPort));
        port.setInputType(InputType.TYPE_CLASS_NUMBER);
        user = field("SSH 用户名", "登录部署机的账户", old == null ? "" : old.target.user);
        choose = ui.button(old == null ? "选择 SSH 私钥文件" : "更换 SSH 私钥文件", false, this::pick);
        form.addView(choose);
        pass = field("私钥口令", "未加密可留空", "");
        secret(pass);
        link = field("Focus 协作者链接", old == null ? "粘贴完整的 #token=… 链接" : "留空继续使用已保存的链接", "");
        secret(link);
        web = field("部署机 Focus 端口", "粘贴链接后自动填写", old == null ? "" : String.valueOf(old.target.webPort));
        web.setInputType(InputType.TYPE_CLASS_NUMBER);
        link.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            public void onTextChanged(CharSequence s, int start, int before, int count) {}
            public void afterTextChanged(Editable value) {
                try { web.setText(String.valueOf(new SshTarget.Link(value.toString()).port)); }
                catch (IllegalArgumentException incomplete) { /* Validate the final value at save. */ }
            }
        });
        form.addView(ui.text("私钥、口令与协作者链接将由 Android Keystore 加密保存在本机，用于自动连接。请使用专用私钥。",13,ui.muted,false));
        message = ui.text("",14,ui.accent,true); form.addView(message);
        ScrollView scroll = new ScrollView(owner); scroll.addView(form);
        dialog = new AlertDialog.Builder(owner).setTitle(old == null ? "添加 SSH 实例" : "编辑 SSH 实例")
            .setView(scroll).setNegativeButton("取消",null).setPositiveButton("验证并保存",null).create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.setOnDismissListener(ignored -> {
            pass.setText(""); link.setText(""); source = null;
            dismissed.run();
        });
        dialog.show();
        dialog.getButton(-1).setOnClickListener(v -> submit());
    }

    private EditText field(String title, String hint, String value) {
        form.addView(style.text(title,14,style.muted,true));
        EditText text = Views.field(owner, form, hint, value);
        text.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        style.gap(form,8);
        return text;
    }
    private void secret(EditText field) {
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        field.setSaveEnabled(false);
    }
    private void pick() {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
        try { owner.startActivityForResult(picker, PICK_KEY); }
        catch (android.content.ActivityNotFoundException unavailable) { error("无法打开系统文件选择器"); }
    }
    void picked(Uri uri) {
        if (dialog.isShowing() && uri != null && "content".equals(uri.getScheme())) {
            source = uri;
            choose.setText("已选择私钥 · 重新选择");
        }
    }

    private byte[] readKey(Uri uri) throws Exception {
        try (InputStream input = owner.getContentResolver().openInputStream(uri)) {
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = input.read(buf)) != -1) {
                if (data.size() + n > 65536) throw new SshTransport.Rejected("私钥文件超过 64 KiB。");
                data.write(buf,0,n);
            }
            return data.toByteArray();
        }
    }
    private void busy(boolean busy) {
        for (int i=0; i<form.getChildCount(); i++) form.getChildAt(i).setEnabled(!busy);
        dialog.getButton(-1).setEnabled(!busy);
        dialog.getButton(-1).setText(busy ? "正在验证…" : "验证并保存");
    }
    private boolean open() { return !owner.isDestroyed() && !owner.isFinishing() && dialog.isShowing(); }
    private void error(String text) {
        if (!open()) return;
        busy(false); message.setText(text);
        message.post(() -> message.requestRectangleOnScreen(new android.graphics.Rect(0,0,message.getWidth(),message.getHeight())));
    }
    private int number(EditText text) {
        try { return SshTarget.port(Integer.parseInt(text.getText().toString())); }
        catch (NumberFormatException invalid) { throw new IllegalArgumentException("请填写有效端口"); }
    }
    private void submit() {
        try {
            String label = name.getText().toString().trim();
            if (label.isEmpty()) { name.setError("请输入名称"); return; }
            String text = link.getText().toString().trim();
            SshTarget.Link grant = text.isEmpty() && old != null ? null : new SshTarget.Link(text);
            SshTarget dest = new SshTarget(host.getText().toString().trim(), number(port),
                user.getText().toString().trim(), grant == null ? old.target.remote : grant.remote, number(web));
            boolean same = old != null && old.target.binding().equals(dest.binding());
            if (!same && (source == null || grant == null)) {
                error("新入口需要选择私钥并粘贴协作者链接。"); return;
            }
            if (source == null && pass.length() != 0) { error("更换口令时请重新选择私钥。"); return; }
            String secret = pass.getText().toString();
            Uri key = source;
            message.setText(""); busy(true);
            new Thread(() -> {
                try {
                    JSONObject data = same && (key == null || grant == null) ? old.credentials(owner) : new JSONObject();
                    if (key != null) {
                        byte[] bytes = readKey(key);
                        try { data.put("key", Base64.getEncoder().encodeToString(bytes)).put("pass",secret); }
                        finally { Arrays.fill(bytes,(byte)0); }
                    }
                    if (grant != null) data.put("token",grant.token);
                    check(label,dest,data,same ? old.pin : "",same);
                } catch (SshTransport.Rejected e) { owner.runOnUiThread(() -> error(e.getMessage())); }
                catch (Exception e) { owner.runOnUiThread(() -> error("无法导入私钥，请重新选择。")); }
            },"focus-ssh-import").start();
        } catch (IllegalArgumentException invalid) { error(invalid.getMessage()); }
    }

    private void check(String label, SshTarget dest, JSONObject data, String pin, boolean reuse) {
        try (SshTransport probe = new SshTransport(dest,0)) {
            SshSite.login(probe,pin,data);
            // Confirm forwarding permission before saving, without sending the token.
            com.jcraft.jsch.Channel channel = probe.channel();
            try { channel.connect(10000); } finally { channel.disconnect(); }
            int local = reuse ? old.local : allocatePort();
            JSONObject entry = SshSite.entry(label,dest,pin,reuse ? old.id : UUID.randomUUID().toString(),local);
            owner.runOnUiThread(() -> {
                if (!open()) return;
                try {
                    SshSite site = new SshSite(entry);
                    site.store(owner,data);
                    if (save.save(entry)) dialog.dismiss();
                    else { if (!reuse) SshSite.erase(owner,site.id); error("无法保存实例。"); }
                } catch (Exception failed) { error("无法安全保存 SSH 凭据，请检查设备存储。"); }
            });
        } catch (SshTransport.Rejected rejection) {
            owner.runOnUiThread(() -> {
                if (!open()) return;
                if (rejection.fingerprint.isEmpty()) { error(rejection.getMessage()); return; }
                boolean changed = !pin.isEmpty();
                String warning = old == null ? "" : "保存新入口会清除原页面、草稿和离线记录。";
                String note = changed ? "主机指纹已变化。请通过其他可信渠道核实新指纹，确认可以向新主机使用此凭据。" + warning
                    + "\n\n原指纹\n" + pin + "\n\n新指纹\n"
                    : "请通过其他可信渠道向部署者核对 SSH 主机指纹。" + warning + "\n\n";
                new AlertDialog.Builder(owner).setTitle(changed ? "SSH 主机指纹变化" : "确认 SSH 主机")
                    .setMessage(dest.host + ":" + dest.sshPort + "\n\n" + note + rejection.fingerprint)
                    .setNegativeButton("取消",(d,w) -> busy(false)).setOnCancelListener(d -> busy(false))
                    .setPositiveButton(changed ? "已核对并更换" : "已核对并信任",(d,w) ->
                        new Thread(() -> check(label,dest,data,rejection.fingerprint,false),"focus-ssh-verify").start()).show();
            });
        } catch (com.jcraft.jsch.JSchException blocked) {
            owner.runOnUiThread(() -> error("无法转发，请检查 Focus 端口、服务状态和 SSH 转发权限。"));
        } catch (Exception failed) {
            owner.runOnUiThread(() -> error("SSH 连接失败，请核对网络、主机和端口。"));
        }
    }

    private int allocatePort() throws Exception {
        for (int n=0; n<32; n++) try (ServerSocket socket = SshTransport.reserve(0)) {
            int local = socket.getLocalPort();
            boolean taken = false;
            for (int i=0; i<sites.length(); i++)
                if (("http://127.0.0.1:" + local).equals(sites.getJSONObject(i).getString("origin"))) taken = true;
            if (!taken) return local;
        }
        throw new java.io.IOException();
    }
}
