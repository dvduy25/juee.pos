package vn.juee.pos;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintManager;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import org.json.JSONObject;

public final class PosActivity extends Activity {
    static final String OPEN_WEB = "vn.juee.pos.OPEN_WEB";
    private static final String HOST = "juee-pos-web.onrender.com";
    private static final String HOME = "https://" + HOST + "/dashboard";
    private static final int CAMERA = 1;
    private static final int FILE = 2;
    private static final int LOCATION = 3;
    private static final int EXPORT = 4;
    private static final int LOADING_SURFACE = 0xfff5f2ff;
    private FrameLayout root;
    private WebView web;
    private View disconnected;
    private TextView statusTitle, statusMessage;
    private Button retry, recover;
    private AndroidRuntime runtime;
    private String localOrigin;
    private String failedUrl = HOME;
    private PermissionRequest cameraRequest;
    private GeolocationPermissions.Callback locationRequest;
    private String locationOrigin;
    private ValueCallback<Uri[]> files;
    private WebMessagePort localCommands;
    private boolean pageFailed;
    private File pendingExport;
    private File stagedExport;
    private OutputStream exportStream;
    private String exportName, exportMime;
    private final AndroidRuntime.Listener runtimeView = new AndroidRuntime.Listener() {
        @Override public void status(String message) { loading("JUEE POS", message, false, false); }
        @Override public void failed(String message) { loading("Chưa mở được JUEE POS", message, true, false); }
        @Override public void ready(String origin, String key) {
            if (isFinishing() || isDestroyed()) return;
            localOrigin = origin;
            CookieManager.getInstance().setCookie(origin, "juee-app=" + key + "; Path=/; HttpOnly; SameSite=Strict", accepted -> {
                if (isFinishing() || isDestroyed()) return;
                if (!Boolean.TRUE.equals(accepted)) { failed("Không mở được phiên ứng dụng trên máy."); return; }
                web.setVisibility(View.VISIBLE);
                web.loadUrl(origin + "/dashboard");
            });
        }
    };

    @Override public void onCreate(Bundle instance) {
        super.onCreate(instance);
        if (instance != null) {
            String savedExport = instance.getString("pendingExport", "");
            if (savedExport.matches("juee-export-[0-9]+\\.tmp")) pendingExport = new File(getCacheDir(), savedExport);
        }
        boolean openWeb = getIntent().getBooleanExtra(OPEN_WEB, false);
        if (!openWeb && AndroidRuntime.available(this)) runtime = AndroidRuntime.get(this);
        if (runtime == null && instance == null && !openWeb && RetailStore.get(this).isLinked()) {
            openOffline();
            finish();
            return;
        }
        root = new FrameLayout(this);
        setSurface(LOADING_SURFACE);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 35) {
                android.graphics.Insets system = insets.getInsets(android.view.WindowInsets.Type.systemBars());
                int bottom = Math.max(system.bottom, insets.getInsets(android.view.WindowInsets.Type.ime()).bottom);
                view.setPadding(system.left, system.top, system.right, bottom);
            }
            return insets;
        });
        setContentView(root);
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setUseWideViewPort(true);
        web.getSettings().setBuiltInZoomControls(true);
        web.getSettings().setDisplayZoomControls(false);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setSupportMultipleWindows(false);
        web.getSettings().setGeolocationEnabled(true);
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isPos(url)) return false;
                if (request.isForMainFrame() && "https".equals(url.getScheme())) openExternal(url);
                return true;
            }

            @Override public void onPageStarted(WebView view, String address, android.graphics.Bitmap icon) {
                pageFailed = false;
                cancelStagedExport();
            }

            @Override public void onPageFinished(WebView view, String address) {
                if (runtime != null && !pageFailed && isPos(Uri.parse(address))) {
                    disconnected.setVisibility(View.GONE);
                    connectLocalCommands(view);
                }
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showConnectionProblem(request.getUrl());
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 500) showConnectionProblem(request.getUrl());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    if (!isPos(request.getOrigin()) || !Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
                        request.deny();
                    } else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        grantCamera(request);
                    } else if (cameraRequest == null) {
                        cameraRequest = request;
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
                    } else {
                        request.deny();
                    }
                });
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (cameraRequest == request) cameraRequest = null;
            }

            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (!isPos(Uri.parse(origin)) || locationRequest != null) {
                    callback.invoke(origin, false, false);
                } else if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                } else {
                    locationOrigin = origin;
                    locationRequest = callback;
                    requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, LOCATION);
                }
            }

            @Override public void onGeolocationPermissionsHidePrompt() { locationRequest = null; }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams options) {
                if (files != null) files.onReceiveValue(null);
                files = callback;
                try {
                    startActivityForResult(options.createIntent(), FILE);
                    return true;
                } catch (ActivityNotFoundException error) {
                    files = null;
                    callback.onReceiveValue(null);
                    return true;
                }
            }
        });
        LinearLayout online = new LinearLayout(this);
        online.setOrientation(LinearLayout.VERTICAL);
        Button offline = new Button(this);
        offline.setAllCaps(false);
        offline.setText("Quầy bán hàng offline");
        offline.setOnClickListener(view -> openOffline());
        if (runtime == null) online.addView(offline, new LinearLayout.LayoutParams(-1, -2));
        FrameLayout content = new FrameLayout(this);
        content.addView(web, new FrameLayout.LayoutParams(-1, -1));
        online.addView(content, new LinearLayout.LayoutParams(-1, 0, 1));
        root.addView(online, new FrameLayout.LayoutParams(-1, -1));
        LinearLayout retryPanel = new LinearLayout(this);
        retryPanel.setOrientation(LinearLayout.VERTICAL);
        retryPanel.setGravity(Gravity.CENTER);
        retryPanel.setPadding(32, 32, 32, 32);
        retryPanel.setBackgroundColor(LOADING_SURFACE);
        statusTitle = new TextView(this);
        statusTitle.setTextSize(22);
        statusTitle.setGravity(Gravity.CENTER);
        retryPanel.addView(statusTitle);
        statusMessage = new TextView(this);
        statusMessage.setGravity(Gravity.CENTER);
        statusMessage.setPadding(0, 12, 0, 24);
        retryPanel.addView(statusMessage);
        retry = new Button(this);
        retry.setText("Thử lại");
        retry.setOnClickListener(view -> {
            if (runtime != null) {
                launchRuntime();
                return;
            }
            disconnected.setVisibility(View.GONE);
            web.setVisibility(View.VISIBLE);
            web.loadUrl(failedUrl);
        });
        retryPanel.addView(retry);
        recover = new Button(this);
        recover.setText("Mở quầy đã lưu");
        recover.setVisibility(View.GONE);
        recover.setOnClickListener(view -> openOffline());
        retryPanel.addView(recover);
        disconnected = retryPanel;
        disconnected.setVisibility(View.GONE);
        content.addView(disconnected, new FrameLayout.LayoutParams(-1, -1));
        if (runtime != null) launchRuntime();
        else if (instance == null || web.restoreState(instance) == null) web.loadUrl(HOME);
    }

    private boolean isPos(Uri url) {
        if (runtime != null) return localOrigin != null && "http".equals(url.getScheme()) &&
            "127.0.0.1".equals(url.getHost()) && localOrigin.equals("http://127.0.0.1:" + url.getPort());
        return "https".equals(url.getScheme()) && HOST.equals(url.getHost()) &&
            (url.getPort() == -1 || url.getPort() == 443);
    }

    private void launchRuntime() {
        loading("JUEE POS", "Đang kiểm tra dữ liệu trên máy…", false, false);
        final android.content.Context app = getApplicationContext();
        new Thread(() -> {
            try {
                RetailStore cache = RetailStore.get(app);
                RetailStore.Link link = cache.link();
                if (link != null && cache.waiting(link) > 0 && RetailCloud.online(app)) {
                    RetailSync.run(app);
                    if (cache.waiting(link) > 0) RetailSync.schedule(app);
                }
                boolean pending = link != null && cache.waiting(link) > 0;
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    if (pending) loading("Còn đơn bán hàng trên phiên bản cũ",
                        "Mở quầy đã lưu để tiếp tục bán hoặc kết nối Internet và gửi hết đơn trước khi dùng bản mới.", true, true);
                    else runtime.open(runtimeView);
                });
            } catch (Exception error) {
                runOnUiThread(() -> runtimeView.failed("Chưa đọc được dữ liệu trên điện thoại."));
            }
        }, "juee-android-migration").start();
    }

    private void loading(String title, String instructions, boolean canRetry, boolean legacy) {
        setSurface(LOADING_SURFACE);
        statusTitle.setText(title);
        statusMessage.setText(instructions);
        retry.setVisibility(canRetry ? View.VISIBLE : View.GONE);
        recover.setVisibility(legacy ? View.VISIBLE : View.GONE);
        disconnected.setVisibility(View.VISIBLE);
    }

    private void setSurface(int color) {
        root.setBackgroundColor(color);
        Window window = getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
        View decor = window.getDecorView();
        int lightBars = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        int flags = decor.getSystemUiVisibility() & ~lightBars;
        decor.setSystemUiVisibility(flags | (Color.luminance(color) > 0.18f ? lightBars : 0));
    }

    private void connectLocalCommands(WebView view) {
        if (localCommands != null) localCommands.close();
        final String origin = localOrigin;
        if (origin == null) return;
        view.evaluateJavascript(
            "if (!window.__jueeLocalCommands) { window.__jueeLocalCommands=true;" +
            "window.addEventListener('message',function(e){" +
            "if(e.data!=='juee-local-v1'||!e.ports[0])return;const port=e.ports[0];" +
            "document.documentElement.setAttribute('data-juee-android-local','');" +
            "let themed,previousSurface;" +
            "const themeObserver=new MutationObserver(syncSurface);" +
            "function syncSurface(){" +
            "const scene=document.querySelector('.access-page,.desk-frame,.landing,.member-kiosk-page')||document.body;" +
            "if(scene!==themed){themeObserver.disconnect();themeObserver.observe(scene,{attributes:true,attributeFilter:['class','data-theme']});themed=scene;}" +
            "const color=getComputedStyle(scene).getPropertyValue('--surface').trim();" +
            "if(color!==previousSurface){previousSurface=color;port.postMessage('surface:'+color);}}" +
            "new MutationObserver(syncSurface).observe(document.body,{childList:true});syncSurface();" +
            "window.print=function(){port.postMessage('print');};" +
            "let exporting=false;const send=(obj)=>port.postMessage(JSON.stringify(obj));" +
            "window.jueeNativeDownload=async function(blob,name){if(exporting)return;exporting=true;try{" +
            "send({action:'export-start',name:name,mime:blob.type});" +
            "for(let offset=0;offset<blob.size;offset+=16384){" +
            "const bytes=new Uint8Array(await blob.slice(offset,offset+16384).arrayBuffer());" +
            "send({action:'export-data',content:btoa(String.fromCharCode(...bytes))});}" +
            "send({action:'export-finish'});" +
            "}catch(e){send({action:'export-cancel'});window.alert('Chưa đọc được tệp xuất.');}" +
            "finally{exporting=false;}};" +
            "window.addEventListener('juee:restart-local',function(){port.postMessage('restart');},{once:true});" +
            "});}", ignored -> {
                if (isDestroyed() || !isPos(Uri.parse(view.getUrl() == null ? "" : view.getUrl()))) return;
                WebMessagePort[] channel = view.createWebMessageChannel();
                localCommands = channel[0];
                localCommands.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override public void onMessage(WebMessagePort port, WebMessage message) {
                        String page = view.getUrl();
                        String command = message.getData();
                        if (command == null || page == null || !isPos(Uri.parse(page))) return;
                        if ("print".equals(command)) {
                            PrintManager printer = getSystemService(PrintManager.class);
                            if (printer != null) printer.print("JUEE POS", view.createPrintDocumentAdapter("JUEE POS"), null);
                        } else if ("restart".equals(command) && "/dashboard/cloud-backup".equals(Uri.parse(page).getPath())) {
                            runtime.restart();
                        } else if (command.matches("surface:#[0-9a-fA-F]{6}")) {
                            setSurface(Color.parseColor(command.substring("surface:".length())));
                        } else if (command.startsWith("{")) {
                            receiveExport(command);
                        }
                    }
                });
                view.postWebMessage(new WebMessage("juee-local-v1", new WebMessagePort[]{channel[1]}), Uri.parse(origin));
            });
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void receiveExport(String message) {
        if (pendingExport != null || message.length() > 24 * 1024) return;
        try {
            JSONObject data = new JSONObject(message);
            switch (data.getString("action")) {
                case "export-start":
                    cancelStagedExport();
                    String name = data.getString("name").replaceAll("[/\\\\\\x00-\\x1f\\x7f]", "_").trim();
                    exportName = name.isEmpty() ? "JUEE-POS.csv" : name.substring(0, Math.min(name.length(), 120));
                    String mime = data.optString("mime").split(";", 2)[0];
                    exportMime = mime.matches("[a-z0-9.+-]+/[a-z0-9.+-]+") ? mime : "application/octet-stream";
                    stagedExport = File.createTempFile("juee-export-", ".tmp", getCacheDir());
                    exportStream = new FileOutputStream(stagedExport);
                    break;
                case "export-data":
                    if (exportStream != null) exportStream.write(Base64.decode(data.getString("content"), Base64.DEFAULT));
                    break;
                case "export-finish":
                    if (exportStream == null) return;
                    exportStream.close();
                    exportStream = null;
                    pendingExport = stagedExport;
                    stagedExport = null;
                    startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(exportMime).putExtra(Intent.EXTRA_TITLE, exportName), EXPORT);
                    break;
                case "export-cancel":
                    cancelStagedExport();
                    break;
                default:
                    break;
            }
        } catch (Exception error) {
            cancelStagedExport();
            if (pendingExport != null) pendingExport.delete();
            pendingExport = null;
            Toast.makeText(this, "Chưa mở được nơi lưu tệp.", Toast.LENGTH_LONG).show();
        }
    }

    private void cancelStagedExport() {
        if (exportStream != null) {
            try { exportStream.close(); } catch (java.io.IOException ignored) { }
            exportStream = null;
        }
        if (stagedExport != null) {
            stagedExport.delete();
            stagedExport = null;
        }
    }

    private void completeExport(int result, Intent intent) {
        File source = pendingExport;
        pendingExport = null;
        if (source == null) return;
        Uri target = result == RESULT_OK && intent != null ? intent.getData() : null;
        if (target == null) { source.delete(); return; }
        new Thread(() -> {
            String feedback;
            try (InputStream from = new FileInputStream(source);
                    OutputStream to = getContentResolver().openOutputStream(target, "wt")) {
                if (to == null) throw new java.io.IOException("No writable document");
                byte[] buffer = new byte[16 * 1024];
                for (int size; (size = from.read(buffer)) != -1;) to.write(buffer, 0, size);
                feedback = "Đã lưu tệp.";
            } catch (Exception error) {
                feedback = "Chưa lưu được tệp.";
            } finally { source.delete(); }
            final String message = feedback;
            runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show());
        }, "juee-export-document").start();
    }

    private void openOffline() {
        startActivity(new Intent(this, OfflineRetailActivity.class));
    }

    private void openExternal(Uri url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url));
        } catch (ActivityNotFoundException ignored) {
            android.widget.Toast.makeText(this, "Chưa có trình duyệt để mở liên kết.", android.widget.Toast.LENGTH_SHORT).show();
        }
    }

    private static void grantCamera(PermissionRequest request) {
        request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
    }

    private void showConnectionProblem(Uri url) {
        pageFailed = true;
        failedUrl = isPos(url) ? url.toString() : HOME;
        web.setVisibility(View.INVISIBLE);
        if (runtime != null) loading("Chưa mở được trang", "Hãy thử mở lại JUEE POS trên điện thoại.", true, false);
        else loading("Chưa kết nối được JUEE POS", "Kiểm tra Wi-Fi hoặc dữ liệu di động rồi thử lại.", true, false);
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(code, permissions, grants);
        if (code == LOCATION && locationRequest != null) {
            locationRequest.invoke(locationOrigin, hasLocationPermission() && isPos(Uri.parse(locationOrigin)), false);
            locationRequest = null;
            locationOrigin = null;
            return;
        }
        if (code != CAMERA || cameraRequest == null) return;
        PermissionRequest pending = cameraRequest;
        cameraRequest = null;
        if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) grantCamera(pending);
        else pending.deny();
    }

    @Override protected void onActivityResult(int code, int result, Intent intent) {
        super.onActivityResult(code, result, intent);
        if (code == EXPORT) { completeExport(result, intent); return; }
        if (code != FILE || files == null) return;
        ValueCallback<Uri[]> callback = files;
        files = null;
        callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, intent));
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override protected void onSaveInstanceState(Bundle instance) {
        if (web != null) web.saveState(instance);
        if (pendingExport != null) instance.putString("pendingExport", pendingExport.getName());
        super.onSaveInstanceState(instance);
    }

    @Override protected void onStop() {
        super.onStop();
        if (runtime != null) new Thread(() -> CookieManager.getInstance().flush(), "juee-save-session").start();
    }

    @Override protected void onDestroy() {
        if (files != null) files.onReceiveValue(null);
        if (cameraRequest != null) cameraRequest.deny();
        if (locationRequest != null) locationRequest.invoke(locationOrigin, false, false);
        if (localCommands != null) localCommands.close();
        cancelStagedExport();
        if (runtime != null) runtime.detach(runtimeView, isFinishing());
        if (pendingExport != null && isFinishing()) pendingExport.delete();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
