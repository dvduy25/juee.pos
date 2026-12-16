package vn.juee.pos;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class RetailStore extends SQLiteOpenHelper {
    private static RetailStore instance;
    private static final String KEY = "juee-retail-sync";
    static final int PENDING = 0, SENT = 1, FROM_WEB = 2;

    static synchronized RetailStore get(Context context) {
        if (instance == null) instance = new RetailStore(context.getApplicationContext());
        return instance;
    }

    private RetailStore(Context context) {
        super(context, "juee-retail.db", null, 2);
        setWriteAheadLoggingEnabled(true);
    }

    @Override public void onConfigure(SQLiteDatabase db) {
        super.onConfigure(db);
        db.execSQL("PRAGMA synchronous=FULL");
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
        db.execSQL("CREATE TABLE products (id TEXT PRIMARY KEY, row TEXT NOT NULL, position INTEGER NOT NULL)");
        db.execSQL("CREATE TABLE stock (id TEXT PRIMARY KEY, row TEXT NOT NULL)");
        db.execSQL("CREATE TABLE receipts (serial INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, "
            + "scope TEXT NOT NULL, state INTEGER NOT NULL, paidAt TEXT NOT NULL, row TEXT NOT NULL, "
            + "syncIssue TEXT, blockedByEarlier INTEGER NOT NULL DEFAULT 0)");
        db.execSQL("CREATE INDEX receipts_scope_state ON receipts(scope,state,serial)");
        db.execSQL("CREATE INDEX receipts_scope_date ON receipts(scope,paidAt DESC)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        if (oldVersion < 2) {
            db.execSQL("ALTER TABLE receipts ADD COLUMN syncIssue TEXT");
            db.execSQL("ALTER TABLE receipts ADD COLUMN blockedByEarlier INTEGER NOT NULL DEFAULT 0");
        }
    }

    static final class Link {
        final String ownerId, key, store, branch;
        final JSONObject ids;
        final String sealed;
        Link(JSONObject value) throws JSONException {
            ownerId = value.getString("ownerId");
            ids = value.getJSONObject("scope");
            key = keyOf(ids);
            store = value.getString("store");
            branch = value.getString("branch");
            sealed = value.getString("credential");
        }
    }

    static String keyOf(JSONObject ids) throws JSONException {
        return ids.getString("tenantId") + "/" + ids.getString("branchId");
    }

    static JSONObject scope(JSONObject source) throws JSONException {
        return new JSONObject().put("tenantId", source.getString("tenantId")).put("branchId", source.getString("branchId"));
    }

    private static String value(SQLiteDatabase db, String key, String fallback) {
        try (Cursor cursor = db.rawQuery("SELECT value FROM settings WHERE key=?", new String[]{key})) {
            return cursor.moveToFirst() ? cursor.getString(0) : fallback;
        }
    }

    private static void put(SQLiteDatabase db, String key, String value) {
        ContentValues row = new ContentValues();
        row.put("key", key);
        row.put("value", value);
        db.insertWithOnConflict("settings", null, row, SQLiteDatabase.CONFLICT_REPLACE);
    }

    synchronized Link link() throws JSONException {
        String raw = value(getReadableDatabase(), "link", "");
        return raw.isEmpty() ? null : new Link(new JSONObject(raw));
    }

    synchronized boolean isLinked() {
        return !value(getReadableDatabase(), "link", "").isEmpty();
    }

    private static int waiting(SQLiteDatabase db, String scope) {
        try (Cursor cursor = db.rawQuery("SELECT count(*) FROM receipts WHERE scope=? AND state=0", new String[]{scope})) {
            return cursor.moveToFirst() ? cursor.getInt(0) : 0;
        }
    }

    synchronized int waiting(Link link) {
        return link == null ? 0 : waiting(getReadableDatabase(), link.key);
    }

    synchronized void saveLink(String ownerId, String token, JSONObject catalog) throws Exception {
        JSONObject ids = catalog.getJSONObject("scope");
        String newScope = keyOf(ids);
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            Link existing = link();
            if (existing != null && waiting(db, existing.key) > 0) {
                if (!existing.key.equals(newScope) || !existing.ownerId.equals(ownerId)) {
                    throw new IllegalArgumentException("Máy còn đơn chờ gửi. Hãy kết nối lại đúng tài khoản và chi nhánh đang lưu.");
                }
            } else {
                saveCatalog(db, catalog);
            }
            JSONObject data = new JSONObject().put("ownerId", ownerId).put("scope", ids)
                .put("store", catalog.getString("store")).put("branch", catalog.getString("branch"))
                .put("credential", seal(token, ownerId, newScope));
            put(db, "link", data.toString());
            put(db, "status", "");
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    private static void insertRows(SQLiteDatabase db, String table, JSONArray input) throws JSONException {
        db.delete(table, null, null);
        for (int i = 0; i < input.length(); i++) {
            JSONObject item = input.getJSONObject(i);
            ContentValues row = new ContentValues();
            row.put("id", item.getString("id"));
            row.put("row", item.toString());
            if ("products".equals(table)) row.put("position", i);
            db.insertOrThrow(table, null, row);
        }
    }

    private static void saveCatalog(SQLiteDatabase db, JSONObject source) throws JSONException {
        insertRows(db, "products", source.getJSONArray("items"));
        insertRows(db, "stock", source.getJSONArray("stock"));
        put(db, "tax", String.valueOf(source.getInt("taxBps")));
        put(db, "promotions", source.getJSONArray("promotions").toString());
        put(db, "catalogAt", source.getString("savedAt"));
        bump(db, "catalogRevision");
    }

    synchronized boolean refreshCatalog(Link link, long salesRevision, JSONObject source) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        Link current = link();
        if (current == null || !current.sealed.equals(link.sealed) || !keyOf(source.getJSONObject("scope")).equals(link.key) ||
            waiting(db, link.key) > 0 || salesRevision != revision(db, "salesRevision")) return false;
        db.beginTransaction();
        try {
            saveCatalog(db, source);
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }

    private static long revision(SQLiteDatabase db, String key) {
        return Long.parseLong(value(db, key, "0"));
    }

    private static void bump(SQLiteDatabase db, String key) {
        put(db, key, String.valueOf(revision(db, key) + 1));
    }

    synchronized long saleRevision() { return revision(getReadableDatabase(), "salesRevision"); }
    synchronized long catalogRevision() { return revision(getReadableDatabase(), "catalogRevision"); }
    synchronized String catalogAt() { return value(getReadableDatabase(), "catalogAt", ""); }
    synchronized String status() { return value(getReadableDatabase(), "status", ""); }
    synchronized long pulled(Link link) { return revision(getReadableDatabase(), "pulled:" + link.key); }

    synchronized void status(Link link, String status) throws JSONException {
        Link current = link();
        if (current != null && current.sealed.equals(link.sealed)) put(getWritableDatabase(), "status", status);
    }

    synchronized List<JSONObject> products() throws JSONException {
        List<JSONObject> items = new ArrayList<>();
        try (Cursor cursor = getReadableDatabase().rawQuery("SELECT row FROM products ORDER BY position", null)) {
            while (cursor.moveToNext()) items.add(new JSONObject(cursor.getString(0)));
        }
        return items;
    }

    private static JSONObject find(SQLiteDatabase db, String table, String id) throws JSONException {
        try (Cursor cursor = db.rawQuery("SELECT row FROM " + table + " WHERE id=?", new String[]{id})) {
            return cursor.moveToFirst() ? new JSONObject(cursor.getString(0)) : null;
        }
    }

    synchronized long stock(String id) throws JSONException {
        return OfflineSale.available(find(getReadableDatabase(), "stock", id), Instant.now());
    }

    synchronized OfflineSale.Totals quote(JSONArray cart, String code) throws JSONException {
        SQLiteDatabase db = getReadableDatabase();
        return OfflineSale.totals(cart, Integer.parseInt(value(db, "tax", "0")),
            new JSONArray(value(db, "promotions", "[]")), code, Instant.now());
    }

    synchronized JSONObject checkout(JSONArray cart, String code, long expected, long cash) throws JSONException {
        if (cash < expected) throw new IllegalArgumentException("Số tiền khách đưa chưa đủ.");
        SQLiteDatabase db = getWritableDatabase();
        Link link = link();
        if (link == null) throw new IllegalStateException("Hãy tải chi nhánh trước khi bán.");
        db.beginTransaction();
        try {
            Map<String, JSONObject> products = new HashMap<>();
            Map<String, JSONObject> stock = new HashMap<>();
            for (int i = 0; i < cart.length(); i++) {
                String id = cart.getJSONObject(i).getString("variantId");
                JSONObject item = find(db, "products", id);
                products.put(id, item);
                if (item != null && !item.isNull("stockId")) {
                    String stockId = item.getString("stockId");
                    if (!stock.containsKey(stockId)) stock.put(stockId, find(db, "stock", stockId));
                }
            }
            JSONObject sale = OfflineSale.build(products, stock, cart, Integer.parseInt(value(db, "tax", "0")),
                new JSONArray(value(db, "promotions", "[]")), code, expected, Instant.now());
            if (sale.toString().getBytes(StandardCharsets.UTF_8).length > 90_000) {
                throw new IllegalArgumentException("Đơn có quá nhiều dòng hoặc lô. Hãy chia thành các hóa đơn nhỏ hơn.");
            }
            for (Map.Entry<String, JSONObject> item : stock.entrySet()) {
                if (item.getValue() == null) continue;
                ContentValues update = new ContentValues();
                update.put("row", item.getValue().toString());
                db.update("stock", update, "id=?", new String[]{item.getKey()});
            }
            db.insertOrThrow("receipts", null, receipt(link, sale, PENDING));
            bump(db, "salesRevision");
            db.setTransactionSuccessful();
            return sale;
        } finally {
            db.endTransaction();
        }
    }

    private static ContentValues receipt(Link link, JSONObject sale, int state) throws JSONException {
        ContentValues values = new ContentValues();
        values.put("id", sale.getString("paymentId"));
        values.put("scope", link.key);
        values.put("state", state);
        values.put("paidAt", sale.getString("paidAt"));
        values.put("row", sale.toString());
        return values;
    }

    static final class PendingReceipt {
        final long serial;
        final JSONObject sale;
        final String issue;
        final boolean blocked;

        PendingReceipt(Cursor cursor) throws JSONException {
            serial = cursor.getLong(0);
            sale = new JSONObject(cursor.getString(1));
            issue = cursor.getString(2);
            blocked = cursor.getInt(3) != 0;
        }
    }

    synchronized List<PendingReceipt> outgoing(Link link, long after) throws JSONException {
        List<PendingReceipt> sales = new ArrayList<>();
        try (Cursor cursor = getReadableDatabase().rawQuery(
                "SELECT serial,row,syncIssue,blockedByEarlier FROM receipts WHERE scope=? AND state=0 AND serial>? ORDER BY serial LIMIT 32",
                new String[]{link.key, String.valueOf(after)})) {
            while (cursor.moveToNext()) sales.add(new PendingReceipt(cursor));
        }
        return sales;
    }

    synchronized void requestRetry(Link link) {
        ContentValues row = new ContentValues();
        row.putNull("syncIssue");
        row.put("blockedByEarlier", 0);
        getWritableDatabase().update("receipts", row, "scope=? AND state=0 AND syncIssue IS NOT NULL", new String[]{link.key});
    }

    synchronized void markHeld(Link link, String id, String detail, boolean blocked) {
        ContentValues row = new ContentValues();
        row.put("syncIssue", detail);
        row.put("blockedByEarlier", blocked ? 1 : 0);
        getWritableDatabase().update("receipts", row, "id=? AND scope=? AND state=0", new String[]{id, link.key});
    }

    synchronized String firstIssue(Link link) {
        try (Cursor cursor = getReadableDatabase().rawQuery(
                "SELECT syncIssue FROM receipts WHERE scope=? AND state=0 AND syncIssue IS NOT NULL ORDER BY serial LIMIT 1",
                new String[]{link.key})) {
            return cursor.moveToFirst() ? cursor.getString(0) : "";
        }
    }

    synchronized void markSent(Link link, String id) {
        ContentValues row = new ContentValues();
        row.put("state", SENT);
        row.putNull("syncIssue");
        row.put("blockedByEarlier", 0);
        getWritableDatabase().update("receipts", row, "id=? AND scope=? AND state=0", new String[]{id, link.key});
    }

    synchronized void importReceipts(Link link, JSONArray entries) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            long position = pulled(link);
            for (int i = 0; i < entries.length(); i++) {
                JSONObject entry = entries.getJSONObject(i);
                long incoming = entry.getLong("position");
                if (incoming <= position) continue;
                db.insertWithOnConflict("receipts", null, receipt(link, entry.getJSONObject("sale"), FROM_WEB), SQLiteDatabase.CONFLICT_IGNORE);
                position = incoming;
            }
            put(db, "pulled:" + link.key, String.valueOf(position));
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    synchronized List<JSONObject> recent(Link link) throws JSONException {
        List<JSONObject> result = new ArrayList<>();
        try (Cursor cursor = getReadableDatabase().rawQuery(
                "SELECT row,state,syncIssue FROM receipts WHERE scope=? ORDER BY paidAt DESC LIMIT 30", new String[]{link.key})) {
            while (cursor.moveToNext()) result.add(new JSONObject(cursor.getString(0)).put("state", cursor.getInt(1)).put("syncIssue", cursor.getString(2)));
        }
        return result;
    }

    static String credential(Link link) throws Exception {
        byte[] bytes = Base64.decode(link.sealed, Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secret(), new GCMParameterSpec(128, bytes, 0, 12));
        cipher.updateAAD(binding(link.ownerId, link.key));
        return new String(cipher.doFinal(bytes, 12, bytes.length - 12), StandardCharsets.UTF_8);
    }

    private static String seal(String value, String owner, String scope) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secret());
        cipher.updateAAD(binding(owner, scope));
        byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        if (iv.length != 12) throw new IllegalStateException("Không tạo được khóa đồng bộ.");
        byte[] result = new byte[12 + encrypted.length];
        System.arraycopy(iv, 0, result, 0, 12);
        System.arraycopy(encrypted, 0, result, 12, encrypted.length);
        return Base64.encodeToString(result, Base64.NO_WRAP);
    }

    private static byte[] binding(String owner, String scope) {
        return (owner + "/" + scope).getBytes(StandardCharsets.UTF_8);
    }

    private static synchronized SecretKey secret() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (keys.containsAlias(KEY)) return (SecretKey) keys.getKey(KEY, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return generator.generateKey();
    }
}
