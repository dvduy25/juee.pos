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
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;

public final class RetailSync {
    interface Remote {
        JSONObject post(String path, JSONObject body, String token) throws Exception;
    }

    static final String REAUTH = "Hãy kết nối lại tài khoản để tiếp tục đồng bộ.";
    static final String WAITING = "Đang chờ Internet để đồng bộ.";
    static final String RELATED_ORDER = "Đơn dùng chung hàng với đơn đang chờ xử lý.";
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
        return run(context, false);
    }

    static boolean run(Context context, boolean retry) {
        RetailStore store = RetailStore.get(context);
        if (!RetailCloud.online(context)) {
            try {
                RetailStore.Link link = store.link();
                if (link != null && !REAUTH.equals(store.status())) store.status(link, WAITING);
            } catch (Exception ignored) { }
            return false;
        }
        return run(store, new RetailCloud(), retry);
    }

    static boolean run(RetailStore store, Remote remote, boolean retry) {
        if (retry) exchange.lock();
        else if (!exchange.tryLock()) return false;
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
            if (retry) store.requestRetry(link);
            int attempted = sendReceipts(store, remote, link, token);
            long revision = store.saleRevision();
            long after = store.pulled(link);
            JSONArray receipts = remote.post("/desktop-cloud/sync/pull", new JSONObject().put("scope", link.ids)
                .put("after", after), token).getJSONArray("entries");
            store.importReceipts(link, receipts);
            String catalogAt = store.catalogAt();
            if (store.waiting(link) == 0 && (attempted > 0 || receipts.length() > 0 || catalogAt.isEmpty() ||
                    Duration.between(Instant.parse(catalogAt), Instant.now()).abs().getSeconds() >= 120)) {
                JSONObject catalog = remote.post("/desktop-cloud/sync/catalog", link.ids, token);
                store.refreshCatalog(link, revision, catalog);
            }
            store.status(link, store.firstIssue(link));
            return attempted < 16 && receipts.length() < 8;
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

    private static int sendReceipts(RetailStore store, Remote remote, RetailStore.Link link, String token) throws Exception {
        int attempted = 0;
        long cursor = 0;
        Set<String> heldStock = new HashSet<>();
        while (attempted < 16) {
            List<RetailStore.PendingReceipt> receipts = store.outgoing(link, cursor);
            if (receipts.isEmpty()) break;
            for (RetailStore.PendingReceipt entry : receipts) {
                cursor = entry.serial;
                JSONObject sale = entry.sale;
                String id = sale.getString("paymentId");
                Set<String> stock = stockKeys(sale.getJSONArray("items"));
                if (!Collections.disjoint(heldStock, stock)) {
                    if (entry.issue == null) store.markHeld(link, id, RELATED_ORDER, true);
                } else if (entry.issue == null || entry.blocked) {
                    attempted++;
                    try {
                        JSONObject response = remote.post("/desktop-cloud/sync/push",
                            new JSONObject().put("scope", link.ids).put("sale", sale), token);
                        if (!response.optBoolean("accepted")) throw new IllegalStateException("Máy chủ chưa xác nhận đã lưu đơn.");
                        store.markSent(link, id);
                    } catch (RetailCloud.Rejected rejected) {
                        if (rejected.status != 400 && rejected.status != 409 && rejected.status != 413) throw rejected;
                        store.markHeld(link, id, rejected.getMessage(), false);
                        heldStock.addAll(stock);
                    }
                    if (attempted >= 16) break;
                    continue;
                }
                heldStock.addAll(stock);
            }
        }
        return attempted;
    }

    private static Set<String> stockKeys(JSONArray items) throws Exception {
        Set<String> keys = new HashSet<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.getJSONObject(i);
            keys.add("variant:" + item.getString("variantId"));
            if (item.has("warehouseItemId") && !item.isNull("warehouseItemId")) {
                keys.add("stock:" + item.getString("warehouseItemId"));
            }
        }
        return keys;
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
