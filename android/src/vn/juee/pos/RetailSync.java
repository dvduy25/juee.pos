package vn.juee.pos;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.app.job.JobParameters;
import android.content.ComponentName;
import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.locks.ReentrantLock;

public final class RetailSync {
    interface Remote {
        JSONObject post(String path, JSONObject body, String token) throws Exception;
    }

    static final String REAUTH = "Hãy kết nối lại tài khoản để tiếp tục đồng bộ.";
    static final String WAITING = "Đang chờ Internet để đồng bộ.";
    private static final ReentrantLock exchange = new ReentrantLock();
    private static final int JOB_ID = 2865;

    static boolean connect(RetailStore store, RetailCloud api, RetailCloud.Connection account, JSONObject branch) throws Exception {
        if (!exchange.tryLock()) return false;
        try {
            RetailStore.Link previous = store.link();
            JSONObject ids = RetailStore.scope(branch);
            JSONObject catalog = api.post("/desktop-cloud/sync/catalog", ids, account.grant);
            store.saveLink(account.owner, account.grant, catalog);
            if (previous != null) {
                try { api.revoke(RetailStore.credential(previous)); } catch (Exception ignored) { }
            }
            return true;
        } finally {
            exchange.unlock();
        }
    }

    static boolean run(Context context) {
        RetailStore store = RetailStore.get(context);
        if (!RetailCloud.online(context)) {
            try {
                RetailStore.Link link = store.link();
                if (link != null && !REAUTH.equals(store.status())) store.status(link, WAITING);
            } catch (Exception ignored) { }
            return false;
        }
        return run(store, new RetailCloud());
    }

    static boolean run(RetailStore store, Remote remote) {
        if (!exchange.tryLock()) return false;
        RetailStore.Link link = null;
        try {
            link = store.link();
            if (link == null || REAUTH.equals(store.status())) return true;
            String token;
            try {
                token = RetailStore.credential(link);
            } catch (Exception error) {
                store.status(link, REAUTH);
                return true;
            }
            List<JSONObject> sales = store.outgoing(link);
            for (JSONObject sale : sales) {
                JSONObject response = remote.post("/desktop-cloud/sync/push", new JSONObject().put("scope", link.ids)
                    .put("sale", sale), token);
                if (!response.optBoolean("accepted")) throw new IllegalStateException("Máy chủ chưa xác nhận đã lưu đơn.");
                store.markSent(link, sale.getString("paymentId"));
            }
            long revision = store.saleRevision();
            if (store.waiting(link) > 0) return false;
            long after = store.pulled(link);
            JSONArray receipts = remote.post("/desktop-cloud/sync/pull", new JSONObject().put("scope", link.ids)
                .put("after", after), token).getJSONArray("entries");
            store.importReceipts(link, receipts);
            String catalogAt = store.catalogAt();
            if (!sales.isEmpty() || receipts.length() > 0 || catalogAt.isEmpty() ||
                    Duration.between(Instant.parse(catalogAt), Instant.now()).abs().getSeconds() >= 120) {
                JSONObject catalog = remote.post("/desktop-cloud/sync/catalog", link.ids, token);
                store.refreshCatalog(link, revision, catalog);
            }
            store.status(link, "");
            return store.waiting(link) == 0;
        } catch (Exception error) {
            String message = WAITING;
            boolean reauth = false;
            if (error instanceof RetailCloud.Rejected) {
                int status = ((RetailCloud.Rejected)error).status;
                if (status == 401 || status == 403) {
                    message = REAUTH;
                    reauth = true;
                } else if (status == 400 || status == 409 || status == 413) {
                    message = error.getMessage();
                }
            }
            if (link != null) {
                try { store.status(link, message); } catch (Exception ignored) { }
            }
            return reauth;
        } finally {
            exchange.unlock();
        }
    }

    static void schedule(Context context) {
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler == null || scheduler.getPendingJob(JOB_ID) != null) return;
        scheduler.schedule(new JobInfo.Builder(JOB_ID, new ComponentName(context, SyncJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true)
            .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL).build());
    }

    public static final class SyncJob extends JobService {
        private volatile JobParameters active;

        @Override public boolean onStartJob(JobParameters params) {
            active = params;
            new Thread(() -> {
                boolean done = run(this);
                if (active == params) {
                    active = null;
                    jobFinished(params, !done);
                }
            }, "juee-android-sync-job").start();
            return true;
        }

        @Override public boolean onStopJob(JobParameters params) {
            active = null;
            return true;
        }
    }
}
