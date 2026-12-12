package vn.juee.pos;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.Arrays;

public final class PosActivity extends Activity {
    static final String OPEN_WEB = "vn.juee.pos.OPEN_WEB";
    private static final String HOST = "juee-pos-web.onrender.com";
    private static final String HOME = "https://" + HOST + "/dashboard";
    private static final int CAMERA = 1;
    private static final int FILE = 2;
    private WebView web;
    private View disconnected;
    private String failedUrl = HOME;
    private PermissionRequest cameraRequest;
    private ValueCallback<Uri[]> files;

    @Override public void onCreate(Bundle instance) {
        super.onCreate(instance);
        if (instance == null && !getIntent().getBooleanExtra(OPEN_WEB, false) && RetailStore.get(this).isLinked()) {
            openOffline();
            finish();
            return;
        }
        Window window = getWindow();
        window.setStatusBarColor(0xfff5f2ff);
        window.setNavigationBarColor(0xfff5f2ff);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xfff5f2ff);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 35) {
                android.graphics.Insets system = insets.getInsets(android.view.WindowInsets.Type.systemBars());
                view.setPadding(system.left, system.top, system.right, system.bottom);
            }
            return insets;
        });
        setContentView(root);
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setSupportMultipleWindows(false);
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isPos(url)) return false;
                if (request.isForMainFrame() && "https".equals(url.getScheme())) openExternal(url);
                return true;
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
        online.addView(offline, new LinearLayout.LayoutParams(-1, -2));
        FrameLayout content = new FrameLayout(this);
        content.addView(web, new FrameLayout.LayoutParams(-1, -1));
        online.addView(content, new LinearLayout.LayoutParams(-1, 0, 1));
        root.addView(online, new FrameLayout.LayoutParams(-1, -1));
        LinearLayout retryPanel = new LinearLayout(this);
        retryPanel.setOrientation(LinearLayout.VERTICAL);
        retryPanel.setGravity(Gravity.CENTER);
        retryPanel.setPadding(32, 32, 32, 32);
        retryPanel.setBackgroundColor(0xfff5f2ff);
        TextView title = new TextView(this);
        title.setText("Chưa kết nối được JUEE POS");
        title.setTextSize(22);
        title.setGravity(Gravity.CENTER);
        retryPanel.addView(title);
        TextView instruction = new TextView(this);
        instruction.setText("Kiểm tra Wi-Fi hoặc dữ liệu di động rồi thử lại.");
        instruction.setGravity(Gravity.CENTER);
        instruction.setPadding(0, 12, 0, 24);
        retryPanel.addView(instruction);
        Button retry = new Button(this);
        retry.setText("Thử lại");
        retry.setOnClickListener(view -> {
            disconnected.setVisibility(View.GONE);
            web.setVisibility(View.VISIBLE);
            web.loadUrl(failedUrl);
        });
        retryPanel.addView(retry);
        disconnected = retryPanel;
        disconnected.setVisibility(View.GONE);
        content.addView(disconnected, new FrameLayout.LayoutParams(-1, -1));
        if (instance == null || web.restoreState(instance) == null) web.loadUrl(HOME);
    }

    private static boolean isPos(Uri url) {
        return "https".equals(url.getScheme()) && HOST.equals(url.getHost()) &&
            (url.getPort() == -1 || url.getPort() == 443);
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
        failedUrl = isPos(url) ? url.toString() : HOME;
        web.setVisibility(View.INVISIBLE);
        disconnected.setVisibility(View.VISIBLE);
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(code, permissions, grants);
        if (code != CAMERA || cameraRequest == null) return;
        PermissionRequest pending = cameraRequest;
        cameraRequest = null;
        if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) grantCamera(pending);
        else pending.deny();
    }

    @Override protected void onActivityResult(int code, int result, Intent intent) {
        super.onActivityResult(code, result, intent);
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
        super.onSaveInstanceState(instance);
    }

    @Override protected void onDestroy() {
        if (files != null) files.onReceiveValue(null);
        if (cameraRequest != null) cameraRequest.deny();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
