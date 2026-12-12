package vn.juee.pos;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.math.BigInteger;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class OfflineSale {
    private static final SecureRandom random = new SecureRandom();
    private static final long MAX_MONEY = 9_007_199_254_740_991L;
    private static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");

    static String id() {
        final char[] digits = "0123456789abcdef".toCharArray();
        final byte[] bytes = new byte[12];
        final char[] result = new char[24];
        random.nextBytes(bytes);
        for (int i = 0; i < bytes.length; i++) {
            result[2 * i] = digits[(bytes[i] & 255) >>> 4];
            result[2 * i + 1] = digits[bytes[i] & 15];
        }
        return new String(result);
    }

    static long unitPrice(JSONObject item, JSONArray modifiers) throws JSONException {
        long price = item.getLong("price");
        for (int i = 0; i < modifiers.length(); i++) {
            price = add(price, modifiers.getJSONObject(i).getLong("additionalPrice"));
        }
        return price;
    }

    static JSONArray modifiers(JSONObject item, JSONArray selection) throws JSONException {
        JSONArray groups = item.optJSONArray("groups");
        JSONArray modifiers = new JSONArray();
        int count = groups == null ? 0 : groups.length();
        if (selection.length() != count) throw new IllegalArgumentException("Lựa chọn sản phẩm đã thay đổi. Hãy thêm lại món.");
        for (int i = 0; i < count; i++) {
            JSONObject group = groups.getJSONObject(i);
            JSONArray options = group.getJSONArray("options");
            JSONArray chosen = selection.getJSONArray(i);
            if (chosen.length() < group.getInt("min") || chosen.length() > group.getInt("max")) {
                throw new IllegalArgumentException("Hãy kiểm tra lựa chọn " + group.getString("name") + ".");
            }
            Set<Integer> unique = new HashSet<>();
            for (int j = 0; j < chosen.length(); j++) {
                int index = chosen.getInt(j);
                if (index < 0 || index >= options.length() || !unique.add(index) || modifiers.length() >= 50) {
                    throw new IllegalArgumentException("Lựa chọn sản phẩm không hợp lệ.");
                }
                modifiers.put(options.getJSONObject(index));
            }
        }
        return modifiers;
    }

    private static long add(long a, long b) {
        long value = Math.addExact(a, b);
        if (value < 0 || value > MAX_MONEY) throw new IllegalArgumentException("Tổng tiền vượt giới hạn.");
        return value;
    }

    private static long multiply(long a, long b) {
        return add(0, Math.multiplyExact(a, b));
    }

    private static long ratio(long value, long numerator, long divisor, boolean round) {
        BigInteger amount = BigInteger.valueOf(value).multiply(BigInteger.valueOf(numerator));
        if (round) amount = amount.add(BigInteger.valueOf(divisor / 2));
        return add(0, amount.divide(BigInteger.valueOf(divisor)).longValueExact());
    }

    static final class Totals {
        final long subtotal, discount, tax, total;
        final JSONObject promotion;
        Totals(long subtotal, long discount, long tax, JSONObject promotion) {
            this.subtotal = subtotal;
            this.discount = discount;
            this.tax = tax;
            this.total = add(subtotal - discount, tax);
            this.promotion = promotion;
        }
    }

    static Totals totals(JSONArray lines, int taxBps, JSONArray promotions, String code, Instant now) throws JSONException {
        long subtotal = 0;
        JSONObject promotion = null;
        if (!code.isEmpty()) {
            for (int i = 0; i < promotions.length(); i++) {
                JSONObject row = promotions.getJSONObject(i);
                if (code.equalsIgnoreCase(row.getString("code")) &&
                    !now.isBefore(Instant.parse(row.getString("startsAt"))) && now.isBefore(Instant.parse(row.getString("endsAt")))) {
                    promotion = row;
                    break;
                }
            }
            if (promotion == null) throw new IllegalArgumentException("Mã giảm giá chưa có trên máy hoặc đã hết hạn.");
        }
        Set<String> eligible = new HashSet<>();
        JSONArray productIds = promotion == null ? null : promotion.optJSONArray("productIds");
        if (productIds != null) for (int i = 0; i < productIds.length(); i++) eligible.add(productIds.getString(i));
        long discountBase = 0;
        for (int i = 0; i < lines.length(); i++) {
            JSONObject line = lines.getJSONObject(i);
            long amount = multiply(line.getLong("unitPrice"), line.getInt("quantity"));
            subtotal = add(subtotal, amount);
            if (productIds == null || eligible.contains(line.getString("productId"))) discountBase = add(discountBase, amount);
        }
        long discount = 0;
        if (promotion != null) {
            if (subtotal < promotion.getLong("minimum")) throw new IllegalArgumentException("Đơn chưa đạt giá trị tối thiểu của khuyến mãi.");
            if (discountBase == 0) throw new IllegalArgumentException("Giỏ hàng chưa có sản phẩm được giảm giá theo mã này.");
            long value = promotion.getLong("value");
            discount = Math.min(discountBase, "PERCENT".equals(promotion.getString("kind")) ?
                ratio(discountBase, value, 100, false) : value);
        }
        return new Totals(subtotal, discount, ratio(subtotal - discount, taxBps, 10000, true), promotion);
    }

    static long available(JSONObject stock, Instant now) throws JSONException {
        if (stock == null) return 0;
        JSONArray lots = stock.getJSONArray("lots");
        String today = now.atZone(VIETNAM).toLocalDate().toString();
        long total = 0;
        for (int i = 0; i < lots.length(); i++) {
            JSONObject lot = lots.getJSONObject(i);
            String expiry = lot.isNull("expiresOn") ? "" : lot.optString("expiresOn", "");
            if (expiry.isEmpty() || expiry.compareTo(today) >= 0) total += lot.getLong("quantity");
        }
        return total;
    }

    private static JSONArray allocate(JSONObject stock, long quantity, String name, Instant now) throws JSONException {
        if (available(stock, now) < quantity) throw new IllegalArgumentException(name + " không đủ tồn kho còn hạn.");
        String today = now.atZone(VIETNAM).toLocalDate().toString();
        String priority = stock.isNull("priorityExpiry") ? "" : stock.optString("priorityExpiry", "");
        JSONArray stored = stock.getJSONArray("lots");
        List<JSONObject> lots = new ArrayList<>();
        for (int i = 0; i < stored.length(); i++) {
            JSONObject lot = stored.getJSONObject(i);
            String date = lot.isNull("expiresOn") ? "" : lot.optString("expiresOn", "");
            if (lot.getLong("quantity") > 0 && (date.isEmpty() || date.compareTo(today) >= 0)) lots.add(lot);
        }
        lots.sort((left, right) -> {
            String a = left.isNull("expiresOn") ? "" : left.optString("expiresOn", "");
            String b = right.isNull("expiresOn") ? "" : right.optString("expiresOn", "");
            if (!priority.isEmpty() && priority.equals(a) != priority.equals(b)) return priority.equals(a) ? -1 : 1;
            return (a.isEmpty() ? "~" : a).compareTo(b.isEmpty() ? "~" : b);
        });
        JSONArray issued = new JSONArray();
        for (JSONObject lot : lots) {
            if (quantity == 0) break;
            long current = lot.getLong("quantity");
            long take = Math.min(quantity, current);
            lot.put("quantity", current - take);
            JSONObject row = new JSONObject().put("itemId", stock.getString("id")).put("quantity", take);
            if (!lot.isNull("expiresOn")) row.put("expiresOn", lot.getString("expiresOn"));
            issued.put(row);
            quantity -= take;
        }
        return issued;
    }

    static JSONObject build(Map<String, JSONObject> items, Map<String, JSONObject> stock, JSONArray cart,
            int tax, JSONArray promotions, String code, long expected, Instant now) throws JSONException {
        if (cart.length() < 1 || cart.length() > 50) throw new IllegalArgumentException("Giỏ hàng cần có từ 1 đến 50 dòng.");
        JSONArray lines = new JSONArray();
        for (int i = 0; i < cart.length(); i++) {
            JSONObject request = cart.getJSONObject(i);
            JSONObject product = items.get(request.getString("variantId"));
            if (product == null) throw new IllegalArgumentException("Sản phẩm đã thay đổi. Hãy chọn lại sản phẩm.");
            int quantity = request.getInt("quantity");
            if (quantity < 1 || quantity > 1000) throw new IllegalArgumentException("Số lượng từ 1 đến 1.000 mỗi dòng.");
            JSONArray mods = modifiers(product, request.getJSONArray("selection"));
            long price = unitPrice(product, mods);
            if (price != request.getLong("unitPrice") || !mods.toString().equals(request.getJSONArray("modifiers").toString())) {
                throw new IllegalArgumentException("Giá hoặc lựa chọn đã thay đổi. Hãy chỉnh lại giỏ.");
            }
            JSONObject line = new JSONObject().put("id", id()).put("productId", product.getString("productId"))
                .put("variantId", product.getString("id")).put("name", product.getString("name")).put("sku", product.getString("sku"))
                .put("quantity", quantity).put("unitPrice", price).put("modifiers", mods);
            if (!product.isNull("unitCost")) line.put("unitCost", product.getLong("unitCost"));
            if (!product.isNull("stockId")) {
                String stockId = product.getString("stockId");
                line.put("warehouseItemId", stockId).put("stockLots",
                    allocate(stock.get(stockId), 1000L * quantity, product.getString("name"), now));
            }
            lines.put(line);
        }
        Totals totals = totals(lines, tax, promotions, code, now);
        if (totals.total != expected || totals.total <= 0) throw new IllegalArgumentException("Tổng tiền đã thay đổi hoặc chưa hợp lệ.");
        String time = now.toString();
        JSONObject sale = new JSONObject().put("orderId", id()).put("billId", id()).put("paymentId", id())
            .put("orderAt", time).put("billedAt", time).put("paidAt", time)
            .put("subtotal", totals.subtotal).put("taxAmount", totals.tax).put("discountAmount", totals.discount)
            .put("totalAmount", totals.total).put("items", lines);
        if (totals.promotion != null) {
            sale.put("promotionCode", totals.promotion.getString("code")).put("promotionName", totals.promotion.getString("name"))
                .put("promotionId", totals.promotion.getString("id"));
        }
        return sale;
    }
}
