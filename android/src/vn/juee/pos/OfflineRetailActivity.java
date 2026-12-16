package vn.juee.pos;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.Editable;
import android.text.InputType;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.text.Normalizer;
import java.text.NumberFormat;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

public final class OfflineRetailActivity extends Activity {
    private static final int INK = 0xff19243a, MUTED = 0xff56637a, LINE = 0xffe1e6f0;
    private static final int ACCENT = 0xff16704e, TINT = 0xffe9f4ee, SURFACE = 0xfff4f6fb, PANEL = 0xffffffff;
    private static final int WARN = 0xff80500b, WARN_BG = 0xfffff3dc;
    private static final Locale VI = new Locale("vi", "VN");
    private static final Pattern ACCENTS = Pattern.compile("\\p{M}");
    private static final DateTimeFormatter LOCAL_TIME = DateTimeFormatter.ofPattern("dd/MM HH:mm")
        .withZone(ZoneId.of("Asia/Ho_Chi_Minh"));
    private static final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final RetailCloud cloud = new RetailCloud();
    private final List<JSONObject> cart = new ArrayList<>();
    private final List<CatalogItem> products = new ArrayList<>();
    private final List<String> categories = new ArrayList<>();
    private RetailStore store;
    private LinearLayout root, deskHeader, categoryBar, statusBar;
    private TextView status, pending, cartCount, cartTotal, emptyCatalog, syncDetailsState, syncDetailsHint;
    private Button cartButton, syncNow;
    private EditText search;
    private ListView inventory;
    private CatalogRows list;
    private String category, searchText = "", promotion = "";
    private long catalogRevision = -1;
    private long nextSync;
    private boolean syncing, setup, committing, wasOnline;
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (!setup) {
                boolean online = RetailCloud.online(OfflineRetailActivity.this);
                refresh(online);
                if (online && (!wasOnline || SystemClock.elapsedRealtime() >= nextSync)) sync(!wasOnline);
                wasOnline = online;
            }
            main.postDelayed(this, 1800);
        }
    };

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = RetailStore.get(this);
        try {
            if (saved != null) {
                searchText = saved.getString("search", "");
                category = saved.getString("category");
                promotion = saved.getString("promotion", "");
                JSONArray items = new JSONArray(saved.getString("cart", "[]"));
                for (int i = 0; i < items.length(); i++) cart.add(items.getJSONObject(i));
            }
            if (store.isLinked()) showDesk();
            else showSetup();
        } catch (Exception error) {
            showSetup();
        }
    }

    @Override protected void onStart() {
        super.onStart();
        wasOnline = false;
        if (store.isLinked()) RetailSync.schedule(this);
        main.removeCallbacks(tick);
        main.post(tick);
    }

    @Override protected void onStop() {
        main.removeCallbacks(tick);
        super.onStop();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        state.putString("cart", new JSONArray(cart).toString());
        state.putString("search", searchText);
        state.putString("category", category);
        state.putString("promotion", promotion);
        super.onSaveInstanceState(state);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void frame() {
        root = new LinearLayout(this);
        deskHeader = null;
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(SURFACE);
        root.setFocusableInTouchMode(true);
        root.setPadding(dp(16), dp(10), dp(16), dp(10));
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                boolean typing = insets.isVisible(android.view.WindowInsets.Type.ime());
                if (deskHeader != null) deskHeader.setVisibility(typing ? View.GONE : View.VISIBLE);
                if (android.os.Build.VERSION.SDK_INT >= 35) {
                    android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
                    int bottom = Math.max(bars.bottom, insets.getInsets(android.view.WindowInsets.Type.ime()).bottom);
                    view.setPadding(dp(16) + bars.left, dp(10) + bars.top, dp(16) + bars.right, dp(10) + bottom);
                }
            }
            return insets;
        });
        getWindow().setStatusBarColor(SURFACE);
        getWindow().setNavigationBarColor(SURFACE);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        setContentView(root);
    }

    private TextView text(String value, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }

    private GradientDrawable panel(int color, int radius, int stroke) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(radius));
        if (stroke != 0) drawable.setStroke(dp(1), stroke);
        return drawable;
    }

    private RippleDrawable touch(int color, int radius, int stroke) {
        return new RippleDrawable(ColorStateList.valueOf(0x2216704e), panel(color, radius, stroke), null);
    }

    private Button button(String label, boolean primary, View.OnClickListener click) {
        Button view = new Button(this);
        view.setAllCaps(false);
        view.setText(label);
        view.setTextSize(14);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setLetterSpacing(0);
        view.setMinWidth(0);
        view.setMinimumWidth(0);
        view.setMinimumHeight(dp(44));
        view.setPadding(dp(8), dp(8), dp(8), dp(8));
        int[][] states = {{-android.R.attr.state_enabled}, {}};
        view.setTextColor(new ColorStateList(states, new int[]{MUTED, primary ? PANEL : ACCENT}));
        view.setBackgroundTintList(null);
        view.setStateListAnimator(null);
        android.graphics.drawable.StateListDrawable background = new android.graphics.drawable.StateListDrawable();
        background.addState(states[0], panel(SURFACE, 10, LINE));
        background.addState(states[1], touch(primary ? ACCENT : TINT, 10, 0));
        view.setBackground(background);
        view.setOnClickListener(click);
        return view;
    }

    private EditText field(String placeholder, int inputType) {
        EditText view = new EditText(this);
        view.setHint(placeholder);
        view.setTextSize(16);
        view.setTextColor(INK);
        view.setHintTextColor(MUTED);
        view.setSingleLine(true);
        view.setInputType(inputType);
        view.setTypeface(Typeface.DEFAULT);
        view.setMinHeight(dp(46));
        view.setPadding(dp(12), dp(11), dp(12), dp(11));
        view.setBackground(panel(PANEL, 12, LINE));
        return view;
    }

    private LinearLayout stack() {
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        return content;
    }

    private void space(LinearLayout view, int size) {
        view.addView(new View(this), new LinearLayout.LayoutParams(1, dp(size)));
    }

    private LinearLayout row() {
        LinearLayout content = new LinearLayout(this);
        content.setGravity(Gravity.CENTER_VERTICAL);
        return content;
    }

    private void openWeb() {
        startActivity(new Intent(this, PosActivity.class).putExtra(PosActivity.OPEN_WEB, true));
    }

    private void showSetup() {
        setup = true;
        frame();
        ScrollView scroll = new ScrollView(this);
        LinearLayout content = stack();
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        space(content, 12);
        content.addView(text("Thiết lập quầy offline", 26, INK, true));
        space(content, 6);
        content.addView(text("Đăng nhập qua Internet bằng tài khoản chủ cửa hàng để tải chi nhánh về điện thoại.", 15, MUTED, false));
        space(content, 16);
        EditText identifier = field("Số điện thoại hoặc email", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        EditText password = field("Mật khẩu", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        content.addView(identifier);
        space(content, 8);
        content.addView(password);
        space(content, 8);
        TextView feedback = text("", 14, MUTED, false);
        Button connect = button("Kết nối tài khoản", true, view -> {
            String account = identifier.getText().toString().trim();
            String secret = password.getText().toString();
            if (account.isEmpty() || secret.isEmpty()) {
                feedback.setText("Hãy nhập tài khoản và mật khẩu.");
                return;
            }
            if (!RetailCloud.online(this)) {
                feedback.setText("Cần Internet để kết nối tài khoản.");
                return;
            }
            password.setText("");
            view.setEnabled(false);
            feedback.setText("Đang kết nối JUEE POS…");
            network.execute(() -> {
                try {
                    RetailCloud.Connection connected = cloud.authenticate(account, secret);
                    runOnUiThread(() -> {
                        if (isDestroyed() || isFinishing()) {
                            network.execute(() -> cloud.revoke(connected.grant));
                            return;
                        }
                        view.setEnabled(true);
                        feedback.setText("");
                        chooseBranch(connected);
                    });
                } catch (Exception error) {
                    runOnUiThread(() -> {
                        view.setEnabled(true);
                        feedback.setText(message(error, "Chưa kết nối được. Hãy thử lại khi có Internet."));
                    });
                }
            });
        });
        content.addView(connect);
        content.addView(feedback);
        space(content, 12);
        if (store.isLinked()) content.addView(button("Về quầy Offline", false, view -> desk()));
        space(content, 8);
        content.addView(button("Mở JUEE POS Web", false, view -> openWeb()));
        root.requestFocus();
    }

    private void chooseBranch(RetailCloud.Connection connection) {
        String[] labels = new String[connection.branches.length()];
        for (int i = 0; i < labels.length; i++) {
            JSONObject row = connection.branches.optJSONObject(i);
            labels[i] = row.optString("store") + " · " + row.optString("branch");
        }
        if (labels.length == 0) {
            network.execute(() -> cloud.revoke(connection.grant));
            notice("Tài khoản chưa có chi nhánh bán lẻ để đồng bộ.");
            return;
        }
        new AlertDialog.Builder(this).setTitle("Chọn chi nhánh dùng offline")
            .setItems(labels, (dialog, index) -> download(connection, connection.branches.optJSONObject(index)))
            .setNegativeButton("Hủy", (dialog, which) -> network.execute(() -> cloud.revoke(connection.grant)))
            .setOnCancelListener(dialog -> network.execute(() -> cloud.revoke(connection.grant))).show();
    }

    private void download(RetailCloud.Connection connection, JSONObject branch) {
        AlertDialog progress = new AlertDialog.Builder(this).setMessage("Đang lưu sản phẩm và tồn kho trên điện thoại…")
            .setCancelable(false).show();
        network.execute(() -> {
            try {
                RetailStore.Link previous = store.link();
                boolean sameBranch = previous != null && previous.ownerId.equals(connection.owner)
                    && previous.ids.getString("tenantId").equals(branch.getString("tenantId"))
                    && previous.ids.getString("branchId").equals(branch.getString("branchId"));
                if (!RetailSync.connect(store, cloud, connection, branch)) throw new IllegalStateException("Đang đồng bộ, hãy thử lại.");
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    progress.dismiss();
                    if (!sameBranch) {
                        cart.clear();
                        promotion = "";
                        category = null;
                        searchText = "";
                    }
                    desk();
                    RetailSync.schedule(this);
                    sync(true);
                });
            } catch (Exception error) {
                cloud.revoke(connection.grant);
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    progress.dismiss();
                    notice(message(error, "Chưa tải được chi nhánh."));
                });
            }
        });
    }

    private void desk() {
        try { showDesk(); }
        catch (Exception error) { notice(message(error, "Chưa mở được quầy bán hàng.")); }
    }

    private void showDesk() throws Exception {
        RetailStore.Link link = store.link();
        if (link == null) { showSetup(); return; }
        setup = false;
        frame();
        deskHeader = stack();
        root.addView(deskHeader);
        LinearLayout header = row();
        ImageView mark = new ImageView(this);
        mark.setImageResource(getApplicationInfo().icon);
        mark.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        header.addView(mark, new LinearLayout.LayoutParams(dp(40), dp(40)));
        LinearLayout identity = stack();
        TextView title = text("Bán lẻ", 24, INK, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
        identity.addView(title);
        space(identity, 3);
        TextView branchName = text(link.store + " · " + link.branch, 13, MUTED, false);
        branchName.setMaxLines(2);
        branchName.setEllipsize(TextUtils.TruncateAt.END);
        identity.addView(branchName);
        LinearLayout.LayoutParams identitySize = new LinearLayout.LayoutParams(0, -2, 1);
        identitySize.leftMargin = dp(10);
        header.addView(identity, identitySize);
        deskHeader.addView(header);
        space(deskHeader, 10);

        LinearLayout actions = row();
        addAction(actions, button("Hóa đơn", false, view -> history()));
        addAction(actions, button("Đồng bộ", false, view -> syncDetails()));
        addAction(actions, button("Mở web", false, view -> openWeb()));
        deskHeader.addView(actions);
        space(deskHeader, 8);

        statusBar = row();
        statusBar.setPadding(dp(10), dp(7), dp(10), dp(7));
        status = text("", 13, ACCENT, true);
        statusBar.addView(status, new LinearLayout.LayoutParams(0, -2, 1));
        pending = text("", 12, MUTED, true);
        pending.setGravity(Gravity.END);
        LinearLayout.LayoutParams queueSize = new LinearLayout.LayoutParams(0, -2, 1);
        queueSize.leftMargin = dp(8);
        statusBar.addView(pending, queueSize);
        deskHeader.addView(statusBar);
        space(deskHeader, 10);

        search = field("Tìm tên, SKU hoặc mã vạch", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        search.setImeOptions(EditorInfo.IME_ACTION_SEARCH | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        search.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(100)});
        search.setText(searchText);
        root.addView(search);

        HorizontalScrollView categoryScroll = new HorizontalScrollView(this);
        categoryScroll.setHorizontalScrollBarEnabled(false);
        categoryBar = row();
        categoryBar.setPadding(0, dp(8), 0, dp(5));
        categoryScroll.addView(categoryBar);
        root.addView(categoryScroll);

        android.widget.FrameLayout results = new android.widget.FrameLayout(this);
        inventory = new ListView(this);
        inventory.setDivider(null);
        inventory.setClipToPadding(false);
        inventory.setPadding(0, 0, 0, dp(6));
        inventory.setSelector(android.R.color.transparent);
        int width = getResources().getConfiguration().screenWidthDp;
        int columns = width < 340 || getResources().getConfiguration().fontScale > 1.3f
            ? 1 : Math.max(2, Math.min(5, (width - 24) / 160));
        list = new CatalogRows(columns);
        inventory.setAdapter(list);
        results.addView(inventory, new android.widget.FrameLayout.LayoutParams(-1, -1));
        emptyCatalog = text("", 15, MUTED, false);
        emptyCatalog.setGravity(Gravity.CENTER);
        emptyCatalog.setPadding(dp(20), dp(16), dp(20), dp(16));
        results.addView(emptyCatalog, new android.widget.FrameLayout.LayoutParams(-1, -1));
        root.addView(results, new LinearLayout.LayoutParams(-1, 0, 1));

        LinearLayout checkout = row();
        checkout.setPadding(dp(12), dp(9), dp(9), dp(9));
        checkout.setBackground(panel(PANEL, 14, LINE));
        LinearLayout summary = stack();
        cartCount = text("", 12, MUTED, false);
        cartTotal = text("", 20, INK, true);
        summary.addView(cartCount);
        space(summary, 2);
        summary.addView(cartTotal);
        checkout.addView(summary, new LinearLayout.LayoutParams(0, -2, 1));
        cartButton = button("Xem giỏ hàng", true, view -> showCart());
        cartButton.setPadding(dp(13), dp(10), dp(13), dp(10));
        checkout.addView(cartButton, new LinearLayout.LayoutParams(-2, -2));
        root.addView(checkout);

        search.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence text, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence text, int start, int before, int count) {
                searchText = text.toString();
                filter(true);
            }
            @Override public void afterTextChanged(Editable text) { }
        });
        search.setOnEditorActionListener((field, action, event) -> {
            if (event != null && (event.getKeyCode() != android.view.KeyEvent.KEYCODE_ENTER
                    || event.getAction() != android.view.KeyEvent.ACTION_UP)) return false;
            InputMethodManager keyboard = getSystemService(InputMethodManager.class);
            if (keyboard != null) keyboard.hideSoftInputFromWindow(search.getWindowToken(), 0);
            String input = searchText.trim();
            if (input.isEmpty()) return true;
            List<JSONObject> matches = new ArrayList<>();
            for (CatalogItem item : products) {
                if (codeMatches(item.product, input)) matches.add(item.product);
            }
            if (matches.isEmpty()) return true;
            search.setText("");
            if (matches.size() == 1) chooseOptions(matches.get(0), 0, new JSONArray());
            else {
                String[] choices = new String[matches.size()];
                for (int i = 0; i < choices.length; i++) {
                    JSONObject item = matches.get(i);
                    choices[i] = item.optString("name") + " · " + money(item.optLong("price"));
                }
                new AlertDialog.Builder(this).setTitle("Chọn sản phẩm").setItems(choices,
                    (dialog, position) -> chooseOptions(matches.get(position), 0, new JSONArray()))
                    .setNegativeButton("Hủy", null).show();
            }
            return true;
        });
        root.requestFocus();
        catalogRevision = -1;
        refresh();
        cartSummary();
    }

    private void addAction(LinearLayout actions, Button button) {
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(0, -2, 1);
        if (actions.getChildCount() > 0) size.leftMargin = dp(6);
        actions.addView(button, size);
    }

    private static String normalized(String text) {
        return ACCENTS.matcher(Normalizer.normalize(text, Normalizer.Form.NFD)).replaceAll("")
            .toLowerCase(VI).replace('đ', 'd');
    }

    private static boolean codeMatches(JSONObject item, String code) {
        for (String field : new String[]{"barcode", "stockBarcode", "sku", "internalBarcode", "stockInternalBarcode"}) {
            if (code.equalsIgnoreCase(item.optString(field, ""))) return true;
        }
        return false;
    }

    private static String categoryName(String category) {
        return category == null ? "Tất cả" : category.isEmpty() ? "Chưa phân loại" : category;
    }

    private void showCategories() {
        if (!categories.contains(category)) category = null;
        categoryBar.removeAllViews();
        if (categories.size() < 2) return;
        addCategory(null);
        for (String name : categories) addCategory(name);
    }

    private void addCategory(String name) {
        boolean selected = Objects.equals(name, category);
        Button chip = button(categoryName(name), selected, view -> {
            if (Objects.equals(name, category)) return;
            category = name;
            for (int i = 0; i < categoryBar.getChildCount(); i++) {
                Button option = (Button) categoryBar.getChildAt(i);
                decorateCategory(option, option == view);
            }
            filter(true);
        });
        decorateCategory(chip, selected);
        chip.setPadding(dp(13), dp(6), dp(13), dp(6));
        chip.setMaxWidth(dp(230));
        chip.setSingleLine(true);
        chip.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(-2, -2);
        size.rightMargin = dp(6);
        categoryBar.addView(chip, size);
    }

    private void decorateCategory(Button chip, boolean selected) {
        chip.setSelected(selected);
        chip.setTextColor(selected ? PANEL : MUTED);
        chip.setBackground(touch(selected ? ACCENT : PANEL, 24, selected ? 0 : LINE));
    }

    private void filter(boolean resetPosition) {
        String input = searchText.trim();
        String query = normalized(input);
        Map<String, List<JSONObject>> sections = new LinkedHashMap<>();
        for (CatalogItem item : products) {
            if (category != null && !category.equals(item.category)) continue;
            if (!query.isEmpty() && !item.searchable.contains(query) && !codeMatches(item.product, input)) continue;
            sections.computeIfAbsent(item.category, name -> new ArrayList<>()).add(item.product);
        }
        list.replace(sections);
        emptyCatalog.setText(products.isEmpty() ? "Chi nhánh chưa có sản phẩm bán lẻ." : "Không tìm thấy sản phẩm phù hợp.");
        emptyCatalog.setVisibility(sections.isEmpty() ? View.VISIBLE : View.GONE);
        if (resetPosition) inventory.setSelection(0);
    }

    private static final class CatalogItem {
        final JSONObject product;
        final String category, searchable;

        CatalogItem(JSONObject product) {
            this.product = product;
            category = product.optString("category", "").trim();
            searchable = normalized(product.optString("name") + " " + category + " " + product.optString("sku"));
        }
    }

    private static final class CatalogRow {
        final String section;
        final List<JSONObject> items;

        CatalogRow(String section, List<JSONObject> items) {
            this.section = section;
            this.items = items;
        }
    }

    private final class CatalogRows extends BaseAdapter {
        private final int columns;
        private final List<CatalogRow> rows = new ArrayList<>();

        CatalogRows(int columns) { this.columns = columns; }

        void replace(Map<String, List<JSONObject>> sections) {
            rows.clear();
            for (Map.Entry<String, List<JSONObject>> section : sections.entrySet()) {
                rows.add(new CatalogRow(categoryName(section.getKey()), null));
                List<JSONObject> items = section.getValue();
                for (int start = 0; start < items.size(); start += columns) {
                    rows.add(new CatalogRow(null, items.subList(start, Math.min(start + columns, items.size()))));
                }
            }
            notifyDataSetChanged();
        }

        @Override public int getCount() { return rows.size(); }
        @Override public CatalogRow getItem(int position) { return rows.get(position); }
        @Override public long getItemId(int position) { return position; }
        @Override public int getViewTypeCount() { return 2; }
        @Override public int getItemViewType(int position) { return getItem(position).items == null ? 0 : 1; }

        @Override public View getView(int position, View reused, ViewGroup parent) {
            CatalogRow data = getItem(position);
            if (data.items == null) {
                TextView heading;
                if (reused == null) {
                    heading = text("", 16, INK, true);
                    heading.setPadding(0, dp(9), 0, dp(8));
                    if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
                } else heading = (TextView) reused;
                heading.setText(data.section);
                return heading;
            }
            LinearLayout tiles;
            if (reused == null) {
                tiles = row();
                tiles.setGravity(Gravity.TOP);
                tiles.setPadding(0, 0, 0, dp(8));
                for (int index = 0; index < columns; index++) {
                    LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(0, -2, 1);
                    if (index > 0) size.leftMargin = dp(8);
                    tiles.addView(new ProductTile(columns > 1), size);
                }
            } else tiles = (LinearLayout) reused;
            for (int index = 0; index < columns; index++) {
                ProductTile tile = (ProductTile) tiles.getChildAt(index);
                if (index < data.items.size()) {
                    tile.bind(data.items.get(index));
                    tile.setVisibility(View.VISIBLE);
                } else tile.setVisibility(View.INVISIBLE);
            }
            return tiles;
        }
    }

    private final class ProductTile extends LinearLayout {
        private final TextView name, sku, price;
        private JSONObject item;

        ProductTile(boolean inGrid) {
            super(OfflineRetailActivity.this);
            setOrientation(VERTICAL);
            setPadding(dp(10), dp(11), dp(10), dp(10));
            setBackground(touch(PANEL, 13, LINE));
            name = text("", 15, INK, true);
            if (inGrid) name.setMinLines(2);
            name.setMaxLines(inGrid ? 2 : 3);
            name.setEllipsize(TextUtils.TruncateAt.END);
            addView(name);
            space(this, 4);
            sku = text("", 12, MUTED, false);
            sku.setSingleLine(true);
            sku.setEllipsize(TextUtils.TruncateAt.END);
            addView(sku);
            space(this, 8);
            LinearLayout bottom = row();
            price = text("", 15, ACCENT, true);
            bottom.addView(price, new LinearLayout.LayoutParams(0, -2, 1));
            TextView plus = text("+", 22, ACCENT, false);
            plus.setGravity(Gravity.CENTER);
            plus.setBackground(panel(TINT, 8, 0));
            bottom.addView(plus, new LinearLayout.LayoutParams(dp(28), dp(28)));
            addView(bottom);
            setFocusable(true);
            setOnClickListener(view -> chooseOptions(item, 0, new JSONArray()));
        }

        void bind(JSONObject product) {
            item = product;
            name.setText(product.optString("name"));
            sku.setText(product.optString("sku"));
            price.setText(money(product.optLong("price")));
            setContentDescription("Thêm " + name.getText() + ", " + sku.getText() + ", " + price.getText());
        }
    }

    private void chooseOptions(JSONObject item, int index, JSONArray selected) {
        JSONArray groups = item.optJSONArray("groups");
        if (groups == null || index >= groups.length()) { add(item, selected); return; }
        JSONObject group = groups.optJSONObject(index);
        JSONArray options = group.optJSONArray("options");
        String[] labels = new String[options.length()];
        boolean[] checks = new boolean[options.length()];
        for (int i = 0; i < labels.length; i++) {
            JSONObject option = options.optJSONObject(i);
            labels[i] = option.optString("name") + "  ·  +" + money(option.optLong("additionalPrice"));
        }
        AlertDialog chooser = new AlertDialog.Builder(this).setTitle(group.optString("name"))
            .setMultiChoiceItems(labels, checks, (dialog, which, ticked) -> checks[which] = ticked)
            .setNegativeButton("Hủy", null).setPositiveButton("Tiếp tục", null).create();
        chooser.setOnShowListener(dialog -> chooser.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            JSONArray chosen = new JSONArray();
            for (int i = 0; i < checks.length; i++) if (checks[i]) chosen.put(i);
            if (chosen.length() < group.optInt("min") || chosen.length() > group.optInt("max")) {
                notice("Chọn từ " + group.optInt("min") + " đến " + group.optInt("max") + " mục.");
                return;
            }
            selected.put(chosen);
            chooser.dismiss();
            chooseOptions(item, index + 1, selected);
        }));
        chooser.show();
    }

    private void add(JSONObject item, JSONArray selection) {
        try {
            JSONArray modifiers = OfflineSale.modifiers(item, selection);
            long price = OfflineSale.unitPrice(item, modifiers);
            for (JSONObject line : cart) {
                if (line.getString("variantId").equals(item.getString("id")) &&
                        line.getJSONArray("selection").toString().equals(selection.toString()) && line.getLong("unitPrice") == price) {
                    line.put("quantity", Math.min(1000, line.getInt("quantity") + 1));
                    cartSummary();
                    return;
                }
            }
            if (cart.size() >= 50) { notice("Giỏ hàng đã đủ 50 dòng."); return; }
            cart.add(new JSONObject().put("variantId", item.getString("id")).put("productId", item.getString("productId"))
                .put("name", item.getString("name")).put("selection", selection).put("modifiers", modifiers)
                .put("unitPrice", price).put("quantity", 1));
            cartSummary();
        } catch (Exception error) {
            notice(message(error, "Chưa thêm được sản phẩm."));
        }
    }

    private void cartSummary() {
        if (cartButton == null) return;
        int quantity = 0;
        for (JSONObject line : cart) quantity += line.optInt("quantity");
        cartCount.setText(quantity == 0 ? "Giỏ hàng trống" : quantity + " sản phẩm · Tạm tính");
        cartTotal.setText(money(subtotal()));
        cartButton.setEnabled(quantity > 0);
    }

    private long subtotal() {
        long amount = 0;
        for (JSONObject line : cart) amount += line.optLong("unitPrice") * line.optInt("quantity");
        return amount;
    }

    private void showCart() {
        if (cart.isEmpty()) return;
        LinearLayout content = dialogContent();
        TextView total = text("Tạm tính  " + money(subtotal()), 19, INK, true);
        EditText code = field("Mã giảm giá", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        code.setText(promotion);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Giỏ hàng").setView(scroll(content))
            .setNegativeButton("Tiếp tục bán", null)
            .setPositiveButton("Thu tiền mặt", null).create();
        for (JSONObject item : new ArrayList<>(cart)) {
            LinearLayout line = stack();
            line.setPadding(dp(12), dp(10), dp(10), dp(9));
            line.setBackground(panel(SURFACE, 12, LINE));
            String name = item.optString("name");
            line.addView(text(name, 16, INK, true));
            JSONArray modifiers = item.optJSONArray("modifiers");
            if (modifiers != null && modifiers.length() > 0) {
                List<String> options = new ArrayList<>();
                for (int index = 0; index < modifiers.length(); index++) {
                    JSONObject option = modifiers.optJSONObject(index);
                    if (option != null) options.add(option.optString("name"));
                }
                line.addView(text(TextUtils.join(", ", options), 13, MUTED, false));
            }
            space(line, 5);
            LinearLayout controls = row();
            controls.addView(text(money(item.optLong("unitPrice")), 15, ACCENT, true),
                new LinearLayout.LayoutParams(0, -2, 1));
            TextView quantity = text(String.valueOf(item.optInt("quantity")), 15, INK, true);
            quantity.setGravity(Gravity.CENTER);
            Button less = button("−", false, view -> {
                change(item, -1, quantity);
                if (item.optInt("quantity") == 0) line.setVisibility(View.GONE);
                total.setText("Tạm tính  " + money(subtotal()));
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(!cart.isEmpty());
                if (cart.isEmpty()) dialog.dismiss();
            });
            less.setContentDescription("Giảm số lượng " + name);
            less.setTextSize(19);
            controls.addView(less, new LinearLayout.LayoutParams(dp(44), -2));
            controls.addView(quantity, new LinearLayout.LayoutParams(dp(48), -2));
            Button more = button("+", false, view -> {
                change(item, 1, quantity);
                total.setText("Tạm tính  " + money(subtotal()));
            });
            more.setContentDescription("Tăng số lượng " + name);
            more.setTextSize(19);
            controls.addView(more, new LinearLayout.LayoutParams(dp(44), -2));
            line.addView(controls);
            content.addView(line);
            space(content, 8);
        }
        content.addView(code);
        space(content, 10);
        content.addView(total);
        code.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence text, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence text, int start, int before, int count) {
                promotion = text.toString().trim().toUpperCase(Locale.ROOT);
            }
            @Override public void afterTextChanged(Editable text) { }
        });
        dialog.setOnShowListener(current -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            dialog.dismiss();
            payment(promotion);
        }));
        showDialog(dialog);
    }

    private void change(JSONObject line, int delta, TextView quantity) {
        try {
            int newValue = Math.max(0, Math.min(1000, line.optInt("quantity") + delta));
            line.put("quantity", newValue);
            if (newValue == 0) cart.remove(line);
            quantity.setText(String.valueOf(newValue));
            cartSummary();
        } catch (Exception error) { notice("Chưa đổi được số lượng."); }
    }

    private void payment(String promotion) {
        if (cart.isEmpty() || committing) return;
        try {
            JSONArray order = new JSONArray(new JSONArray(cart).toString());
            OfflineSale.Totals totals = store.quote(order, promotion);
            if (totals.total <= 0) { notice("Tổng tiền cần lớn hơn 0 đ."); showCart(); return; }
            LinearLayout content = dialogContent();
            LinearLayout totalsPanel = stack();
            totalsPanel.setPadding(dp(12), dp(10), dp(12), dp(10));
            totalsPanel.setBackground(panel(TINT, 12, 0));
            totalsPanel.addView(text("Cần thu", 14, ACCENT, true));
            totalsPanel.addView(text(money(totals.total), 26, INK, true));
            if (totals.discount > 0) totalsPanel.addView(text("Giảm giá  " + money(totals.discount), 13, MUTED, false));
            if (totals.tax > 0) totalsPanel.addView(text("Thuế  " + money(totals.tax), 13, MUTED, false));
            content.addView(totalsPanel);
            space(content, 12);
            EditText cash = field("Tiền khách đưa", InputType.TYPE_CLASS_NUMBER);
            cash.setKeyListener(android.text.method.DigitsKeyListener.getInstance("0123456789."));
            cash.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(25)});
            cash.setText(amount(totals.total));
            cash.setSelectAllOnFocus(true);
            TextView cashLabel = text("Tiền khách đưa", 14, INK, true);
            cash.setId(View.generateViewId());
            cashLabel.setLabelFor(cash.getId());
            content.addView(cashLabel);
            space(content, 5);
            content.addView(cash);
            space(content, 7);
            TextView change = text("Tiền thừa  0 đ", 15, ACCENT, true);
            content.addView(change);
            AlertDialog confirm = new AlertDialog.Builder(this).setTitle("Thanh toán tiền mặt").setView(scroll(content))
                .setNegativeButton("Quay lại", (dialog, which) -> showCart())
                .setPositiveButton("Xác nhận đã thu", null).create();
            cash.addTextChangedListener(new TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
                @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                    Button submit = confirm.getButton(AlertDialog.BUTTON_POSITIVE);
                    try {
                        long value = cashValue(s.toString());
                        String shown = amount(value);
                        if (!shown.contentEquals(s)) {
                            cash.setText(shown);
                            cash.setSelection(shown.length());
                        }
                        boolean enough = value >= totals.total;
                        change.setTextColor(enough ? ACCENT : WARN);
                        change.setText(enough ? "Tiền thừa  " + money(value - totals.total) :
                            "Còn thiếu  " + money(totals.total - value));
                        if (submit != null) submit.setEnabled(enough);
                    } catch (Exception ignored) {
                        change.setTextColor(WARN);
                        change.setText("Nhập số tiền khách đưa.");
                        if (submit != null) submit.setEnabled(false);
                    }
                }
                @Override public void afterTextChanged(Editable text) { }
            });
            confirm.setOnShowListener(dialog -> confirm.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
                if (committing) return;
                committing = true;
                try {
                    long tendered = cashValue(cash.getText().toString());
                    store.checkout(order, promotion, totals.total, tendered);
                    cart.clear();
                    this.promotion = "";
                    cartSummary();
                    confirm.dismiss();
                    refresh();
                    RetailSync.schedule(this);
                    sync(true);
                    showDialog(new AlertDialog.Builder(this).setTitle("Thanh toán thành công")
                        .setMessage("Đã lưu đơn " + money(totals.total) + " trên điện thoại.\nTiền thừa " + money(tendered - totals.total))
                        .setPositiveButton("Bán đơn tiếp", null).create());
                } catch (Exception error) {
                    change.setTextColor(WARN);
                    change.setText(message(error, "Chưa lưu được đơn. Hãy kiểm tra giỏ hàng."));
                } finally { committing = false; }
            }));
            showDialog(confirm);
        } catch (Exception error) {
            notice(message(error, "Chưa tính được tiền đơn."));
            showCart();
        }
    }

    private LinearLayout dialogContent() {
        LinearLayout content = stack();
        content.setPadding(dp(20), dp(12), dp(20), dp(12));
        content.setFocusableInTouchMode(true);
        content.requestFocus();
        return content;
    }

    private ScrollView scroll(LinearLayout content) {
        ScrollView scroll = new ScrollView(this);
        scroll.addView(content);
        return scroll;
    }

    private void showDialog(AlertDialog dialog) {
        dialog.show();
        Button positive = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        if (positive != null) {
            positive.setAllCaps(false);
            positive.setTextColor(new ColorStateList(new int[][]{{-android.R.attr.state_enabled}, {}}, new int[]{MUTED, ACCENT}));
        }
        Button negative = dialog.getButton(AlertDialog.BUTTON_NEGATIVE);
        if (negative != null) {
            negative.setAllCaps(false);
            negative.setTextColor(MUTED);
        }
    }

    private void history() {
        try {
            RetailStore.Link link = store.link();
            List<JSONObject> history = store.recent(link);
            LinearLayout content = dialogContent();
            if (history.isEmpty()) content.addView(text("Chưa có hóa đơn trên điện thoại.", 15, MUTED, false));
            AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Hóa đơn gần đây")
                .setView(scroll(content)).setNegativeButton("Đóng", null).create();
            for (JSONObject sale : history) {
                LinearLayout card = stack();
                card.setPadding(dp(12), dp(9), dp(12), dp(9));
                card.setBackground(touch(SURFACE, 12, LINE));
                String total = money(sale.getLong("totalAmount"));
                boolean waiting = sale.getInt("state") == RetailStore.PENDING;
                String issue = sale.optString("syncIssue", "");
                String state = waiting ? (issue.isEmpty() ? "Chờ gửi" : "Cần kiểm tra") :
                    sale.getInt("state") == RetailStore.FROM_WEB ? "Từ web" : "Đã lên web";
                String at = LOCAL_TIME.format(Instant.parse(sale.getString("paidAt")));
                card.addView(text(total, 17, INK, true));
                card.addView(text(at + " · " + state, 13, waiting ? WARN : ACCENT, false));
                if (!issue.isEmpty()) card.addView(text(issue, 13, WARN, false));
                card.setFocusable(true);
                card.setContentDescription(total + ", " + at + ", " + state);
                card.setOnClickListener(view -> {
                    dialog.dismiss();
                    showReceipt(sale, at, state);
                });
                content.addView(card);
                space(content, 7);
            }
            showDialog(dialog);
        } catch (Exception error) { notice(message(error, "Chưa mở được lịch sử.")); }
    }

    private void showReceipt(JSONObject sale, String at, String state) {
        LinearLayout content = dialogContent();
        content.addView(text(at + " · " + state, 14, MUTED, false));
        space(content, 8);
        JSONArray items = sale.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null) content.addView(text(item.optInt("quantity") + " × " + item.optString("name"), 15, INK, false));
        }
        space(content, 12);
        content.addView(text(money(sale.optLong("totalAmount")), 22, ACCENT, true));
        showDialog(new AlertDialog.Builder(this).setTitle("Chi tiết hóa đơn").setView(scroll(content))
            .setNegativeButton("Về hóa đơn", (dialog, which) -> history()).setPositiveButton("Đóng", null).create());
    }

    private void syncDetails() {
        LinearLayout content = dialogContent();
        LinearLayout cloudStatus = stack();
        cloudStatus.setPadding(dp(12), dp(10), dp(12), dp(10));
        cloudStatus.setBackground(panel(TINT, 12, 0));
        syncDetailsState = text("", 16, INK, true);
        syncDetailsHint = text("", 14, MUTED, false);
        cloudStatus.addView(syncDetailsState);
        cloudStatus.addView(syncDetailsHint);
        content.addView(cloudStatus);
        space(content, 10);
        syncNow = button("Đồng bộ ngay", true, view -> sync(true, true));
        content.addView(syncNow);
        space(content, 14);
        syncStep(content, "Lưu đơn trên điện thoại",
            "Khi xác nhận đã thu tiền mặt, quầy lưu hóa đơn và cập nhật tồn kho trên máy, kể cả khi mất mạng.");
        syncStep(content, "Tự gửi lên web khi có mạng",
            "Quầy gửi các đơn chờ và phần trừ kho lên đúng chi nhánh. Hóa đơn chuyển sang Đã lên web khi máy chủ xác nhận. Nếu gửi lỗi, đơn vẫn nằm trong hàng đợi.");
        syncStep(content, "Khi đổi điện thoại",
            "Trên máy cũ, chờ số đơn chờ gửi về 0. Trên máy mới, đăng nhập và tải lại chi nhánh để lấy dữ liệu từ web.");
        syncStep(content, "Sao lưu dữ liệu doanh nghiệp",
            "Quầy Android đồng bộ giao dịch bán lẻ tiền mặt. Để tạo bản sao dữ liệu doanh nghiệp, dùng mục Sao lưu đám mây trên JUEE POS Offline cho Windows hoặc Mac.");
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Đồng bộ và sao lưu").setView(scroll(content))
            .setPositiveButton("Đóng", null).create();
        content.addView(button("Kết nối lại tài khoản", false, view -> {
            dialog.dismiss();
            showSetup();
        }));
        dialog.setOnDismissListener(current -> {
            syncDetailsState = null;
            syncDetailsHint = null;
            syncNow = null;
        });
        refresh();
        showDialog(dialog);
    }

    private void syncStep(LinearLayout content, String heading, String explanation) {
        content.addView(text(heading, 15, INK, true));
        content.addView(text(explanation, 14, MUTED, false));
        space(content, 10);
    }

    private void refresh() { refresh(RetailCloud.online(this)); }

    private void refresh(boolean online) {
        if (setup || status == null) return;
        try {
            RetailStore.Link link = store.link();
            int waiting = store.waiting(link);
            String state = store.status();
            String label;
            if (RetailSync.REAUTH.equals(state)) label = "Cần kết nối lại";
            else if (!online) label = "Đang bán offline";
            else if (syncing) label = "Đang đồng bộ";
            else if (!state.isEmpty()) label = "Chờ đồng bộ";
            else label = "Đang online";
            String queue = waiting + " đơn chờ gửi";
            boolean warning = !online || !state.isEmpty();
            if (!label.contentEquals(status.getText())) {
                statusBar.setBackground(panel(warning ? WARN_BG : TINT, 10, 0));
                status.setTextColor(warning ? WARN : ACCENT);
                status.setText(label);
            }
            if (!queue.contentEquals(pending.getText())) pending.setText(queue);
            if (syncDetailsState != null) {
                String summary = label + " · " + queue;
                String hint = !online ? "Đơn đã thu tiền được lưu trên điện thoại." :
                    state.isEmpty() ? "Đơn chờ được tự gửi khi có Internet." : state;
                if (!summary.contentEquals(syncDetailsState.getText())) syncDetailsState.setText(summary);
                if (!hint.contentEquals(syncDetailsHint.getText())) syncDetailsHint.setText(hint);
                syncNow.setEnabled(online && !syncing && !RetailSync.REAUTH.equals(state));
            }
            long revision = store.catalogRevision();
            if (revision != catalogRevision) {
                List<JSONObject> catalog = store.products();
                products.clear();
                categories.clear();
                for (JSONObject product : catalog) {
                    CatalogItem item = new CatalogItem(product);
                    products.add(item);
                    if (!categories.contains(item.category)) categories.add(item.category);
                }
                catalogRevision = revision;
                showCategories();
                filter(false);
            }
        } catch (Exception error) { status.setText("Chưa đọc được trạng thái dữ liệu."); }
    }

    private void sync(boolean urgent) {
        sync(urgent, false);
    }

    private void sync(boolean urgent, boolean retry) {
        if (syncing) return;
        if (!RetailCloud.online(this)) { refresh(); return; }
        syncing = true;
        nextSync = SystemClock.elapsedRealtime() + (urgent ? 8000 : 20000);
        refresh(true);
        final android.content.Context context = getApplicationContext();
        network.execute(() -> {
            RetailSync.run(context, retry);
            runOnUiThread(() -> {
                syncing = false;
                if (!isDestroyed()) refresh();
            });
        });
    }

    private String amount(long value) { return NumberFormat.getIntegerInstance(VI).format(value); }
    private String money(long value) { return amount(value) + " đ"; }
    private static long cashValue(String value) {
        try { return Long.parseLong(value.replace(".", "")); }
        catch (NumberFormatException error) { throw new IllegalArgumentException("Hãy nhập số tiền khách đưa."); }
    }
    private void notice(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }
    private static String message(Exception error, String fallback) {
        return error instanceof IllegalArgumentException || error instanceof RetailCloud.Rejected || error instanceof IllegalStateException
            ? error.getMessage() : fallback;
    }
}
