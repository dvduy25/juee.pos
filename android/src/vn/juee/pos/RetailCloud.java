package vn.juee.pos;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class RetailCloud implements RetailSync.Remote {
    static final String ORIGIN = "https://juee-pos-web.onrender.com";
    private static final int BODY_LIMIT = 13 * 1024 * 1024;

    static final class Rejected extends IOException {
        final int status;
        Rejected(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    static boolean online(Context context) {
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        Network net = manager == null ? null : manager.getActiveNetwork();
        NetworkCapabilities caps = net == null ? null : manager.getNetworkCapabilities(net);
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    @Override public JSONObject post(String path, JSONObject body, String token) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(ORIGIN + "/api/v1" + path).openConnection();
        connection.setRequestMethod("POST");
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(12000);
        connection.setReadTimeout(path.equals("/auth/login") ? 65000 : 25000);
        connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        connection.setRequestProperty("Accept", "application/json");
        connection.setRequestProperty("Origin", ORIGIN);
        if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
        connection.setDoOutput(true);
        byte[] encoded = body.toString().getBytes(StandardCharsets.UTF_8);
        connection.setFixedLengthStreamingMode(encoded.length);
        try {
            try (java.io.OutputStream output = connection.getOutputStream()) {
                output.write(encoded);
            }
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) {
                String message = status >= 500 ? "Máy chủ JUEE POS đang khởi động hoặc chưa phản hồi." : "Máy chủ chưa chấp nhận yêu cầu.";
                try {
                    JSONObject detail = new JSONObject(read(connection.getErrorStream(), 2048));
                    if (detail.opt("message") instanceof String) message = detail.getString("message");
                    else if (detail.optJSONArray("message") != null && detail.getJSONArray("message").length() > 0) {
                        message = detail.getJSONArray("message").getString(0);
                    }
                } catch (Exception ignored) { }
                throw new Rejected(status, message);
            }
            return new JSONObject(read(connection.getInputStream(), BODY_LIMIT));
        } finally {
            connection.disconnect();
        }
    }

    private static String read(InputStream input, int limit) throws IOException {
        if (input == null) return "";
        try (InputStream stream = input; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] bytes = new byte[8192];
            for (int size; (size = stream.read(bytes)) != -1;) {
                if (output.size() + size > limit) throw new IOException("Dữ liệu tải về vượt giới hạn.");
                output.write(bytes, 0, size);
            }
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    static final class Connection {
        final String owner, grant;
        final JSONArray branches;
        Connection(String owner, String grant, JSONArray branches) {
            this.owner = owner;
            this.grant = grant;
            this.branches = branches;
        }
    }

    Connection authenticate(String identifier, String password) throws Exception {
        String field = identifier.contains("@") ? "email" : "phone";
        JSONObject login = post("/auth/login", new JSONObject().put(field, identifier.trim()).put("password", password), null);
        String access = login.getString("accessToken");
        String grant = null;
        try {
            String owner = identity(access);
            grant = post("/desktop-cloud/sync/grant", new JSONObject(), access).getString("token");
            JSONArray branches = post("/desktop-cloud/sync/branches", new JSONObject(), grant).getJSONArray("branches");
            return new Connection(owner, grant, branches);
        } catch (Exception error) {
            if (grant != null) revoke(grant);
            throw error;
        } finally {
            try { post("/auth/logout", new JSONObject(), access); } catch (Exception ignored) { }
        }
    }

    private String identity(String access) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(ORIGIN + "/api/v1/auth/me").openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(12000);
        connection.setReadTimeout(20000);
        connection.setRequestProperty("Authorization", "Bearer " + access);
        try {
            if (connection.getResponseCode() != 200) throw new IOException("Chưa xác minh được tài khoản.");
            return new JSONObject(read(connection.getInputStream(), 16_384)).getString("id");
        } finally {
            connection.disconnect();
        }
    }

    void revoke(String grant) {
        try { post("/desktop-cloud/sync/revoke", new JSONObject(), grant); } catch (Exception ignored) { }
    }
}
