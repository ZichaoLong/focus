package org.focus.mobile;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;
import com.jcraft.jsch.Session;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * A page and its short-lived management documents share one reserved origin.
 * Main thread owns the leases. Each instance serializes SSH work off the UI thread.
 */
final class SshConnection {
    interface Events {
        void ready(String cookie);
        void failed(String reason, boolean terminal);
    }

    private static final class Endpoint {
        final SshSite site;
        final SshTransport tunnel;
        final ExecutorService worker = Executors.newSingleThreadExecutor();
        int leases, active;
        Network network;

        Endpoint(SshSite site) throws IOException {
            this.site = site;
            tunnel = new SshTransport(site.target, site.local);
        }

        void disconnect() {
            Session old = tunnel.detach();
            if (old != null) worker.execute(old::disconnect);
        }

        String connect(Context ctx, boolean login, String cookies) throws Exception {
            if (tunnel.connected() && !login) return null;
            JSONObject secrets = site.credentials(ctx);
            if (!tunnel.connected()) SshSite.login(tunnel,site.pin,secrets);
            return login ? SshBootstrap.exchange(tunnel,site.local,secrets.getString("token"),cookies) : null;
        }
    }

    private static final Map<String,Endpoint> endpoints = new HashMap<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Context app;
    private final SshSite site;
    private final Events events;
    private final boolean management;
    private Endpoint endpoint;
    private boolean active, connecting, login, blocked, closed, background;
    private String previous;
    private int generation, failures;
    private final Runnable tick = this::check;
    private final Runnable idle = this::pause;

    SshConnection(Context ctx, JSONObject entry, boolean management, Events events) throws Exception {
        this.app = ctx.getApplicationContext();
        this.site = new SshSite(entry);
        this.events = events;
        this.management = management;
    }

    void open(boolean authenticate, String cookies) {
        if (closed) return;
        blocked = false;
        failures = 0;
        login = authenticate;
        previous = cookies;
        if (endpoint == null) {
            Endpoint reserved = endpoints.get(site.id);
            if (reserved == null) {
                try { reserved = new Endpoint(site); }
                catch (IOException | RuntimeException busy) {
                    blocked = true;
                    events.failed("本机端口 " + site.local + " 无法独占，已停止加载。释放端口后重试。",true);
                    return;
                }
                endpoints.put(site.id,reserved);
            }
            endpoint = reserved;
            endpoint.leases++;
        }
        main.removeCallbacks(idle);
        if (!active) { active = true; endpoint.active++; }
        start();
    }

    boolean foreground() {
        background = false;
        main.removeCallbacks(idle);
        if (closed || blocked || endpoint == null) return false;
        if (!active) { active = true; endpoint.active++; }
        check();
        return !connecting && endpoint.tunnel.connected();
    }

    void background() {
        background = true;
        main.removeCallbacks(tick);
        main.removeCallbacks(idle);
        main.postDelayed(idle, 30000);
    }

    void pause() {
        main.removeCallbacksAndMessages(null);
        if (!active) return;
        active = false;
        generation++;
        connecting = false;
        if (--endpoint.active == 0) {
            Endpoint reserved = endpoint;
            reserved.disconnect();
            // Cancel a handshake which was still in progress at the time of pause.
            reserved.worker.execute(() -> {
                Session old = reserved.tunnel.detach();
                if (old != null) old.disconnect();
            });
        }
    }

    private void check() {
        main.removeCallbacks(tick);
        if (!active || connecting || blocked || background) return;
        if (login || !endpoint.tunnel.connected() || differentNetwork()) start();
        else main.postDelayed(tick, 4000);
    }

    private boolean differentNetwork() {
        ConnectivityManager manager = app.getSystemService(ConnectivityManager.class);
        Network current = manager == null ? null : manager.getActiveNetwork();
        if (java.util.Objects.equals(current,endpoint.network)) return false;
        boolean changed = endpoint.network != null;
        endpoint.network = current;
        if (changed) endpoint.disconnect();
        return changed;
    }

    private void start() {
        main.removeCallbacks(tick);
        int epoch = ++generation;
        connecting = true;
        differentNetwork();
        boolean redeem = login;
        String cookies = previous;
        Endpoint reserved = endpoint;
        reserved.worker.execute(() -> {
            try {
                String result = reserved.connect(app,redeem,cookies);
                main.post(() -> {
                    if (generation != epoch || !active) return;
                    connecting = false;
                    failures = 0;
                    login = false;
                    previous = null;
                    if (!management) main.postDelayed(tick,4000);
                    events.ready(result);
                });
            } catch (SshTransport.Rejected invalid) {
                main.post(() -> fail(epoch,invalid.getMessage(),true));
            } catch (Exception unavailable) {
                main.post(() -> fail(epoch,"无法连接 SSH 或 Focus，检查网络、端口和转发权限。",false));
            }
        });
    }

    private void fail(int epoch, String reason, boolean terminal) {
        if (generation != epoch || !active) return;
        connecting = false;
        blocked = terminal;
        if (terminal) {
            previous = null;
            pause();
        } else if (!management) {
            main.postDelayed(tick,Math.min(30000L,1000L << Math.min(failures++,5)));
        }
        events.failed(reason,terminal);
    }

    void close() {
        if (closed) return;
        closed = true;
        pause();
        if (endpoint != null && --endpoint.leases == 0) {
            endpoints.remove(site.id);
            Session last = endpoint.tunnel.stop();
            if (last != null) endpoint.worker.execute(last::disconnect);
            endpoint.worker.shutdown();
        }
        endpoint = null;
        previous = null;
    }
}
