package vn.juee.pos;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.system.Os;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.Comparator;
import java.util.Locale;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

final class AndroidRuntime {
    interface Listener {
        void status(String message);
        void ready(String origin, String key);
        void failed(String message);
    }

    private static final String ARCHIVE = "juee-runtime.zip";
    private static final String LINKS = "juee-runtime-links.txt";
    private static final String TAG = "JueeLocalRuntime";
    private static AndroidRuntime instance;
    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Listener listener;
    private volatile Process process;
    private String origin, key, releaseError;
    private String status = "Đang chuẩn bị JUEE POS trên điện thoại…";
    private boolean starting, restartRequested, closing;

    static boolean available(Context context) {
        try (InputStream asset = context.getAssets().open(ARCHIVE)) {
            return true;
        } catch (IOException error) {
            return false;
        }
    }

    static synchronized AndroidRuntime get(Context context) {
        if (instance == null) instance = new AndroidRuntime(context.getApplicationContext());
        return instance;
    }

    private AndroidRuntime(Context context) { this.context = context; }

    void open(Listener view) {
        listener = view;
        if (closing && (starting || process != null)) {
            restartRequested = true;
            view.status("Đang mở lại JUEE POS…");
        } else if (origin != null) view.ready(origin, key);
        else if (starting) view.status(status);
        else launch();
    }

    void restart() {
        if (listener == null) return;
        if (!starting && process == null) {
            launch();
            return;
        }
        restartRequested = true;
        origin = null;
        listener.status("Đang mở lại JUEE POS…");
        Process child = process;
        if (child != null) child.destroy();
    }

    void detach(Listener view, boolean stop) {
        if (listener != view) return;
        listener = null;
        if (!stop) return;
        closing = true;
        origin = null;
        Process child = process;
        if (child != null) child.destroy();
    }

    private void launch() {
        origin = null;
        releaseError = null;
        restartRequested = false;
        closing = false;
        starting = true;
        key = accessKey();
        status = "Đang chuẩn bị JUEE POS trên điện thoại…";
        if (listener != null) listener.status(status);
        final String launchKey = key;
        new Thread(() -> run(launchKey), "juee-local-runtime").start();
    }

    private void run(String launchKey) {
        try {
            File files = context.getFilesDir();
            File data = new File(files, "pos");
            File temp = new File(data, "tmp");
            if (!temp.mkdirs() && !temp.isDirectory()) throw new IOException("Không mở được thư mục dữ liệu.");
            File libraries = new File(context.getApplicationInfo().nativeLibraryDir);
            File runtime = install(files, libraries);
            File dependencies = new File(runtime, "native");
            ProcessBuilder builder = new ProcessBuilder(
                new File(libraries, "libjuee_native_node.so").getAbsolutePath(),
                new File(runtime, "local-server.cjs").getAbsolutePath(), data.getAbsolutePath(), runtime.getAbsolutePath()
            ).directory(data).redirectErrorStream(true);
            Map<String, String> env = builder.environment();
            env.put("LD_LIBRARY_PATH", dependencies.getAbsolutePath());
            env.put("JUEE_ANDROID_RUNTIME", dependencies.getAbsolutePath());
            env.put("JUEE_ANDROID_LIBRARIES", libraries.getAbsolutePath());
            env.put("JUEE_ANDROID_ARGON2", new File(libraries, "libjuee_argon2.so").getAbsolutePath());
            env.put("JUEE_ANDROID_VIEW_KEY", launchKey);
            env.put("NODE_ENV", "production");
            env.put("NEXT_TELEMETRY_DISABLED", "1");
            env.put("HOME", data.getAbsolutePath());
            env.put("TMPDIR", temp.getAbsolutePath());
            env.put("LANG", "C.UTF-8");
            env.put("TZ", "Asia/Ho_Chi_Minh");
            Process child = builder.start();
            process = child;
            try (BufferedReader lines = new BufferedReader(new InputStreamReader(child.getInputStream(), StandardCharsets.UTF_8))) {
                for (String line; (line = lines.readLine()) != null;) {
                    String message = line;
                    if (message.startsWith("status: ") || message.startsWith("ready: ") || message.startsWith("failed: ")) {
                        main.post(() -> report(message, launchKey));
                    } else if (message.startsWith("diagnostic: ")) Log.i(TAG, message);
                }
            }
            child.waitFor();
        } catch (Exception error) {
            Log.e(TAG, "Local runtime failed", error);
        } finally {
            main.post(() -> finished(launchKey));
        }
    }

    private File install(File files, File libraryDir) throws Exception {
        long installedAt = context.getPackageManager().getPackageInfo(context.getPackageName(), 0).lastUpdateTime;
        File runtime = new File(files, "runtime-" + installedAt);
        File marker = new File(runtime, ".ready");
        if (marker.isFile()) return runtime;
        if (!runtime.mkdirs() && !runtime.isDirectory()) throw new IOException("Không chuẩn bị được ứng dụng.");
        try (ZipInputStream zip = new ZipInputStream(context.getAssets().open(ARCHIVE))) {
            byte[] buffer = new byte[64 * 1024];
            String root = runtime.getCanonicalPath() + File.separator;
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null;) {
                File target = new File(runtime, entry.getName());
                if (!target.getCanonicalPath().startsWith(root)) throw new IOException("Tệp ứng dụng không hợp lệ.");
                if (entry.isDirectory()) {
                    if (!target.mkdirs() && !target.isDirectory()) throw new IOException("Không tạo được thư mục ứng dụng.");
                } else {
                    File parent = target.getParentFile();
                    if (!parent.mkdirs() && !parent.isDirectory()) throw new IOException("Không tạo được thư mục ứng dụng.");
                    try (FileOutputStream output = new FileOutputStream(target)) {
                        for (int length; (length = zip.read(buffer)) != -1;) output.write(buffer, 0, length);
                    }
                }
            }
        }
        File nativeDir = new File(runtime, "native");
        try (BufferedReader links = new BufferedReader(new InputStreamReader(context.getAssets().open(LINKS), StandardCharsets.UTF_8))) {
            for (String line; (line = links.readLine()) != null;) {
                String[] fields = line.split(" ", -1);
                if (fields.length != 2 || !fields[0].matches("libjuee_[a-zA-Z0-9_+-]+\\.so")
                        || !fields[1].matches("(guest/lib/)?lib[a-zA-Z0-9_.+-]+")
                            && !fields[1].equals("guest/lib/ld-linux-aarch64.so.1")) {
                    throw new IOException("Thư viện Android không hợp lệ.");
                }
                File link = new File(nativeDir, fields[1]);
                File library = new File(libraryDir, fields[0]);
                File parent = link.getParentFile();
                if (!library.isFile() || (!parent.mkdirs() && !parent.isDirectory())) throw new IOException("Thiếu thư viện Android.");
                Files.deleteIfExists(link.toPath());
                Os.symlink(library.getAbsolutePath(), link.getAbsolutePath());
            }
        }
        if (!marker.createNewFile()) throw new IOException("Không hoàn tất được cài đặt.");
        File[] previous = files.listFiles((dir, name) -> name.matches("runtime-[0-9]+") && !name.equals(runtime.getName()));
        if (previous != null) for (File folder : previous) removeProgramCache(folder);
        return runtime;
    }

    private void removeProgramCache(File folder) {
        try (Stream<Path> entries = Files.walk(folder.toPath())) {
            for (Path entry : entries.sorted(Comparator.reverseOrder()).collect(Collectors.toList())) Files.deleteIfExists(entry);
        } catch (IOException error) {
            Log.w(TAG, "Unable to remove an old program cache", error);
        }
    }

    private void report(String line, String currentKey) {
        if (!currentKey.equals(key)) return;
        if (closing || restartRequested) {
            Process child = process;
            if (child != null) child.destroy();
            return;
        }
        if (line.startsWith("status: ")) {
            status = line.substring(8);
            if (listener != null) listener.status(status);
        } else if (line.startsWith("ready: ")) {
            Uri address = Uri.parse(line.substring(7));
            if (!"http".equals(address.getScheme()) || !"127.0.0.1".equals(address.getHost()) || address.getPort() <= 0) return;
            origin = "http://127.0.0.1:" + address.getPort();
            starting = false;
            if (listener != null) listener.ready(origin, key);
        } else if (line.startsWith("failed: ")) {
            releaseError = line.substring(8);
        }
    }

    private void finished(String currentKey) {
        if (!currentKey.equals(key)) return;
        process = null;
        origin = null;
        starting = false;
        if (restartRequested && listener != null) launch();
        else if (!closing && listener != null) listener.failed(releaseError == null
            ? "Chưa mở được JUEE POS trên điện thoại." : releaseError);
    }

    private static String accessKey() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder value = new StringBuilder(64);
        for (byte next : bytes) value.append(String.format(Locale.ROOT, "%02x", next & 255));
        return value.toString();
    }
}
