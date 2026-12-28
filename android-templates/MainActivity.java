package de.abdruckatelier.mobil;

import android.Manifest;
import android.app.Dialog;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.graphics.Color;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Custom Capacitor MainActivity for AbdruckMobil.
 * 1. Keeps Firebase Google signInWithPopup inside an in-app WebView Dialog (onCreateWindow)
 *    so sessionStorage and window.opener stay intact and never bounce to an external browser.
 * 2. Intercepts Android hardware/gesture Back via OnBackPressedDispatcher so Back navigates
 *    within AbdruckMobil and requires double-tap on the home screen before leaving the app.
 * 3. Exposes native AbdruckAndroidTorch bridge (CameraManager.setTorchMode) as a reliable LED
 *    flashlight fallback alongside WebRTC track torch constraints.
 * 4. Ensures Android runtime CAMERA permission is granted and forwards WebView getUserMedia requests.
 * 5. Exposes native AbdruckAndroidUpdater JS bridge for SHA-256 verified APK auto-updates.
 */
public class MainActivity extends BridgeActivity {
    private static final int CAMERA_PERMISSION_REQUEST_CODE = 2048;
    private PermissionRequest pendingWebViewPermissionRequest;
    private String cachedRearFlashCameraId = null;
    private boolean nativeTorchEnabled = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Route native Android Back button / gesture through AbdruckMobil's in-app router
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (bridge != null && bridge.getWebView() != null) {
                    bridge.getWebView().evaluateJavascript(
                            "(function(){ return window.__abdruckHandleAndroidBack ? window.__abdruckHandleAndroidBack() : 'exit_confirmed'; })()",
                            result -> {
                                if ("\"exit_confirmed\"".equals(result)) {
                                    moveTaskToBack(true);
                                }
                            }
                    );
                } else {
                    moveTaskToBack(true);
                }
            }
        });

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            WebSettings settings = webView.getSettings();

            // Clean Android WebView marker so Google OAuth does not block login with disallowed_useragent
            String ua = settings.getUserAgentString();
            if (ua != null) {
                String cleanUa = ua
                        .replace("; wv)", ")")
                        .replace("; wv", "")
                        .replaceAll("Version/[0-9.]+\\s*", "");
                settings.setUserAgentString(cleanUa);
            }

            // Enable in-app popup windows and third-party cookies for Firebase signInWithPopup
            settings.setDomStorageEnabled(true);
            settings.setJavaScriptCanOpenWindowsAutomatically(true);
            settings.setSupportMultipleWindows(true);

            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            cookieManager.setAcceptThirdPartyCookies(webView, true);

            webView.addJavascriptInterface(new AndroidUpdaterBridge(), "AbdruckAndroidUpdater");
            webView.addJavascriptInterface(new AndroidTorchBridge(), "AbdruckAndroidTorch");

            webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public boolean onCreateWindow(
                        WebView view,
                        boolean isDialog,
                        boolean isUserGesture,
                        Message resultMsg
                ) {
                    if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
                        return false;
                    }

                    final Dialog popupDialog = new Dialog(
                            MainActivity.this,
                            android.R.style.Theme_DeviceDefault_Light_NoActionBar_Fullscreen
                    );
                    final WebView popupWebView = new WebView(MainActivity.this);
                    WebSettings ps = popupWebView.getSettings();
                    ps.setJavaScriptEnabled(true);
                    ps.setDomStorageEnabled(true);
                    ps.setJavaScriptCanOpenWindowsAutomatically(true);
                    ps.setSupportMultipleWindows(false);

                    String mainUa = view.getSettings().getUserAgentString();
                    if (mainUa != null && !mainUa.isEmpty()) {
                        ps.setUserAgentString(mainUa);
                    }

                    CookieManager cm = CookieManager.getInstance();
                    cm.setAcceptCookie(true);
                    cm.setAcceptThirdPartyCookies(popupWebView, true);

                    popupWebView.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                            Uri uri = request != null ? request.getUrl() : null;
                            String scheme = uri != null ? uri.getScheme() : null;
                            if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                                return false;
                            }
                            return true;
                        }
                    });

                    popupWebView.setWebChromeClient(new WebChromeClient() {
                        @Override
                        public void onCloseWindow(WebView window) {
                            runOnUiThread(() -> {
                                try {
                                    if (popupDialog.isShowing()) {
                                        popupDialog.dismiss();
                                    }
                                } catch (Exception ignored) {
                                }
                            });
                        }
                    });

                    final FrameLayout popupContainer = new FrameLayout(MainActivity.this);
                    popupContainer.setBackgroundColor(Color.WHITE);
                    popupContainer.addView(
                            popupWebView,
                            new FrameLayout.LayoutParams(
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                    ViewGroup.LayoutParams.MATCH_PARENT
                            )
                    );
                    ViewCompat.setOnApplyWindowInsetsListener(popupContainer, (v, windowInsets) -> {
                        Insets bars = windowInsets.getInsets(
                                WindowInsetsCompat.Type.systemBars()
                                        | WindowInsetsCompat.Type.displayCutout()
                        );
                        Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                        v.setPadding(
                                bars.left,
                                bars.top,
                                bars.right,
                                Math.max(bars.bottom, ime.bottom)
                        );
                        return WindowInsetsCompat.CONSUMED;
                    });

                    popupDialog.setContentView(
                            popupContainer,
                            new ViewGroup.LayoutParams(
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                    ViewGroup.LayoutParams.MATCH_PARENT
                            )
                    );
                    popupDialog.setCancelable(true);
                    popupDialog.setOnDismissListener(d -> {
                        try {
                            CookieManager.getInstance().flush();
                            popupWebView.stopLoading();
                            popupWebView.loadUrl("about:blank");
                            popupWebView.destroy();
                        } catch (Exception ignored) {
                        }
                    });
                    popupDialog.show();
                    Window popupWindow = popupDialog.getWindow();
                    if (popupWindow != null) {
                        WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(
                                popupWindow,
                                popupWindow.getDecorView()
                        );
                        controller.setAppearanceLightStatusBars(true);
                        controller.setAppearanceLightNavigationBars(true);
                    }
                    ViewCompat.requestApplyInsets(popupContainer);

                    WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                    transport.setWebView(popupWebView);
                    resultMsg.sendToTarget();
                    return true;
                }

                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> {
                        boolean asksForCamera = false;
                        for (String resource : request.getResources()) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                                asksForCamera = true;
                                break;
                            }
                        }

                        if (!asksForCamera) {
                            request.deny();
                            return;
                        }

                        if (ContextCompat.checkSelfPermission(
                                MainActivity.this,
                                Manifest.permission.CAMERA
                        ) == PackageManager.PERMISSION_GRANTED) {
                            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                        } else {
                            pendingWebViewPermissionRequest = request;
                            ActivityCompat.requestPermissions(
                                    MainActivity.this,
                                    new String[]{Manifest.permission.CAMERA},
                                    CAMERA_PERMISSION_REQUEST_CODE
                            );
                        }
                    });
                }
            });
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        if (nativeTorchEnabled) {
            setNativeTorchInternal(false);
        }
    }

    @Override
    public void onDestroy() {
        if (nativeTorchEnabled) {
            setNativeTorchInternal(false);
        }
        super.onDestroy();
    }

    private String findRearFlashCameraId(CameraManager cm) {
        if (cachedRearFlashCameraId != null) {
            return cachedRearFlashCameraId;
        }
        try {
            String fallbackFlashId = null;
            for (String id : cm.getCameraIdList()) {
                CameraCharacteristics chars = cm.getCameraCharacteristics(id);
                Boolean hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                if (!Boolean.TRUE.equals(hasFlash)) continue;
                Integer facing = chars.get(CameraCharacteristics.LENS_FACING);
                if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                    cachedRearFlashCameraId = id;
                    return id;
                }
                if (fallbackFlashId == null) {
                    fallbackFlashId = id;
                }
            }
            cachedRearFlashCameraId = fallbackFlashId;
            return fallbackFlashId;
        } catch (Exception e) {
            return null;
        }
    }

    private boolean setNativeTorchInternal(boolean enabled) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return false;
        }
        try {
            CameraManager cm = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
            if (cm == null) return false;
            String cameraId = findRearFlashCameraId(cm);
            if (cameraId == null) return false;
            cm.setTorchMode(cameraId, enabled);
            nativeTorchEnabled = enabled;
            return true;
        } catch (Exception e) {
            if (!enabled) {
                nativeTorchEnabled = false;
            }
            return false;
        }
    }

    private class AndroidTorchBridge {
        @JavascriptInterface
        public boolean setTorch(boolean enabled) {
            return setNativeTorchInternal(enabled);
        }

        @JavascriptInterface
        public boolean isAvailable() {
            try {
                CameraManager cm = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
                return cm != null && findRearFlashCameraId(cm) != null;
            } catch (Exception e) {
                return false;
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == CAMERA_PERMISSION_REQUEST_CODE && pendingWebViewPermissionRequest != null) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                pendingWebViewPermissionRequest.grant(
                        new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE}
                );
            } else {
                pendingWebViewPermissionRequest.deny();
            }
            pendingWebViewPermissionRequest = null;
        }
    }

    private boolean isAllowedGitHubUrl(String rawUrl) {
        try {
            URL u = new URL(rawUrl);
            if (!"https".equalsIgnoreCase(u.getProtocol())) return false;
            String host = u.getHost().toLowerCase(Locale.ROOT);
            return host.equals("github.com")
                    || host.equals("api.github.com")
                    || host.endsWith(".githubusercontent.com")
                    || host.equals("objects.githubusercontent.com");
        } catch (Exception e) {
            return false;
        }
    }

    private HttpURLConnection openConnectionFollowingRedirects(String initialUrl, int timeoutMs) throws Exception {
        String currentUrl = initialUrl;
        for (int hop = 0; hop < 7; hop++) {
            if (!isAllowedGitHubUrl(currentUrl)) {
                throw new SecurityException("Nicht freigegebene Update-Adresse.");
            }
            URL url = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestProperty("User-Agent", "AbdruckMobil-Android-Updater");
            conn.setRequestProperty("Cache-Control", "no-cache");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IllegalStateException("Weiterleitung ohne Zieladresse.");
                }
                currentUrl = new URL(url, location).toString();
                continue;
            }
            return conn;
        }
        throw new IllegalStateException("Zu viele Weiterleitungen beim Update-Abruf.");
    }

    private void emitUpdateEvent(String phase, int progress, String message) {
        if (bridge == null || bridge.getWebView() == null) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("phase", phase);
            obj.put("progress", progress);
            obj.put("message", message);
            final String jsArg = JSONObject.quote(obj.toString());
            runOnUiThread(() -> {
                if (bridge != null && bridge.getWebView() != null) {
                    bridge.getWebView().evaluateJavascript(
                            "window.__abdruckAndroidUpdateEvent && window.__abdruckAndroidUpdateEvent(" + jsArg + ");",
                            null
                    );
                }
            });
        } catch (Exception ignored) {
        }
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

    private String extractCertSha256(PackageInfo pInfo) {
        if (pInfo == null) return null;
        try {
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && pInfo.signingInfo != null) {
                sigs = pInfo.signingInfo.hasMultipleSigners()
                        ? pInfo.signingInfo.getApkContentsSigners()
                        : pInfo.signingInfo.getSigningCertificateHistory();
            } else {
                //noinspection deprecation
                sigs = pInfo.signatures;
            }
            if (sigs == null || sigs.length == 0 || sigs[0] == null) return null;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return bytesToHex(md.digest(sigs[0].toByteArray()));
        } catch (Exception e) {
            return null;
        }
    }

    private String getInstalledSigningCertSha256() {
        try {
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? PackageManager.GET_SIGNING_CERTIFICATES
                    : PackageManager.GET_SIGNATURES;
            PackageInfo pInfo = getPackageManager().getPackageInfo(getPackageName(), flags);
            return extractCertSha256(pInfo);
        } catch (Exception e) {
            return null;
        }
    }

    private String getApkSigningCertSha256(File apkFile) {
        try {
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? PackageManager.GET_SIGNING_CERTIFICATES
                    : PackageManager.GET_SIGNATURES;
            PackageInfo pInfo = getPackageManager().getPackageArchiveInfo(apkFile.getAbsolutePath(), flags);
            return extractCertSha256(pInfo);
        } catch (Exception e) {
            return null;
        }
    }

    private boolean copyApkToPublicDownloads(File sourceApk, String displayName) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, displayName);
                values.put(MediaStore.Downloads.MIME_TYPE, "application/vnd.android.package-archive");
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                ContentResolver resolver = getContentResolver();
                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return false;
                try (InputStream in = new FileInputStream(sourceApk);
                     OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) return false;
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                    }
                    out.flush();
                }
                return true;
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    private class AndroidUpdaterBridge {
        @JavascriptInterface
        public int getNativeVersionCode() {
            try {
                PackageInfo pInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    return (int) pInfo.getLongVersionCode();
                }
                //noinspection deprecation
                return pInfo.versionCode;
            } catch (Exception e) {
                return 0;
            }
        }

        @JavascriptInterface
        public String getNativeVersionName() {
            try {
                PackageInfo pInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
                return pInfo.versionName != null ? pInfo.versionName : "1.0.0";
            } catch (Exception e) {
                return "1.0.0";
            }
        }

        @JavascriptInterface
        public String fetchManifestJson(String manifestUrl) {
            HttpURLConnection conn = null;
            try {
                conn = openConnectionFollowingRedirects(manifestUrl, 12000);
                if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) {
                    return "";
                }
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[4096];
                    int read;
                    int total = 0;
                    while ((read = in.read(buffer)) != -1) {
                        total += read;
                        if (total > 262144) break;
                        out.write(buffer, 0, read);
                    }
                    return out.toString(StandardCharsets.UTF_8.name());
                }
            } catch (Exception e) {
                return "";
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        @JavascriptInterface
        public void downloadAndInstallApk(
                final String downloadUrl,
                final String fileName,
                final String expectedSha256
        ) {
            new Thread(() -> {
                HttpURLConnection conn = null;
                File apkFile = null;
                try {
                    emitUpdateEvent("downloading", 1, "Neue APK wird heruntergeladen…");
                    conn = openConnectionFollowingRedirects(downloadUrl, 30000);
                    int status = conn.getResponseCode();
                    if (status < 200 || status >= 300) {
                        throw new IllegalStateException("APK-Download fehlgeschlagen (HTTP " + status + ").");
                    }

                    long totalLength = conn.getContentLengthLong();
                    String safeName = (fileName != null && !fileName.trim().isEmpty())
                            ? fileName.replaceAll("[^a-zA-Z0-9._-]", "_")
                            : "AbdruckMobil-Android-Update.apk";
                    if (!safeName.toLowerCase(Locale.ROOT).endsWith(".apk")) {
                        safeName = safeName + ".apk";
                    }

                    apkFile = new File(getCacheDir(), safeName);
                    if (apkFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        apkFile.delete();
                    }

                    MessageDigest digest = MessageDigest.getInstance("SHA-256");
                    long received = 0;
                    int lastPct = -1;

                    try (InputStream in = new BufferedInputStream(conn.getInputStream());
                         FileOutputStream fos = new FileOutputStream(apkFile)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                            digest.update(buf, 0, n);
                            received += n;
                            if (totalLength > 0) {
                                int pct = (int) Math.min(99, (received * 100) / totalLength);
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    emitUpdateEvent("downloading", pct, "APK wird geladen… " + pct + " %");
                                }
                            }
                        }
                        fos.flush();
                    }

                    String actualHash = bytesToHex(digest.digest());
                    if (expectedSha256 != null
                            && expectedSha256.trim().length() == 64
                            && !actualHash.equalsIgnoreCase(expectedSha256.trim())) {
                        //noinspection ResultOfMethodCallIgnored
                        apkFile.delete();
                        throw new SecurityException("Prüfsumme der APK-Datei stimmt nicht überein.");
                    }

                    final File finalApk = apkFile;
                    final String installedSig = getInstalledSigningCertSha256();
                    final String incomingSig = getApkSigningCertSha256(finalApk);
                    final boolean signatureMismatch = installedSig != null
                            && incomingSig != null
                            && !installedSig.equalsIgnoreCase(incomingSig);

                    if (signatureMismatch) {
                        boolean savedToDownloads = copyApkToPublicDownloads(finalApk, "AbdruckMobil-Update.apk");
                        emitUpdateEvent(
                                "available",
                                100,
                                savedToDownloads
                                        ? "Diese installierte Version nutzt noch eine ältere Signatur. Die neue APK wurde unter „Downloads/AbdruckMobil-Update.apk“ gespeichert – bitte AbdruckMobil einmalig deinstallieren und diese Datei installieren. Danach funktionieren alle künftigen Updates automatisch."
                                        : "Diese installierte Version nutzt noch eine ältere Signatur. Bitte AbdruckMobil einmalig deinstallieren und die aktuelle APK neu installieren – danach funktionieren alle künftigen Updates automatisch."
                        );
                        return;
                    }

                    runOnUiThread(() -> {
                        try {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                                    && !getPackageManager().canRequestPackageInstalls()) {
                                emitUpdateEvent(
                                        "available",
                                        100,
                                        "Bitte erlauben Sie einmalig „Aus dieser Quelle installieren“ für AbdruckMobil und tippen Sie danach erneut auf Update installieren."
                                );
                                Intent permIntent = new Intent(
                                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                        Uri.parse("package:" + getPackageName())
                                );
                                permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                startActivity(permIntent);
                                return;
                            }

                            Uri contentUri = FileProvider.getUriForFile(
                                    MainActivity.this,
                                    getPackageName() + ".fileprovider",
                                    finalApk
                            );

                            Intent installIntent = new Intent(Intent.ACTION_VIEW);
                            installIntent.setDataAndType(
                                    contentUri,
                                    "application/vnd.android.package-archive"
                            );
                            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(installIntent);

                            emitUpdateEvent(
                                    "installing",
                                    100,
                                    "Android-Installer geöffnet – bitte „Aktualisieren“ bestätigen."
                            );
                        } catch (Exception installErr) {
                            emitUpdateEvent(
                                    "error",
                                    0,
                                    "Android-Installer konnte nicht geöffnet werden: " + installErr.getMessage()
                            );
                        }
                    });
                } catch (Exception err) {
                    if (apkFile != null && apkFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        apkFile.delete();
                    }
                    emitUpdateEvent(
                            "error",
                            0,
                            err.getMessage() != null ? err.getMessage() : "Update-Download fehlgeschlagen."
                    );
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }).start();
        }
    }
}
