# 未コミットの変更

~~~~diff
diff --git a/src/cart.js b/src/cart.js
index 3a1b2c4..5d6e7f8 100644
--- a/src/cart.js
+++ b/src/cart.js
@@ -12,9 +12,14 @@ export function total(items) {
   let sum = 0;
   for (const item of items) {
-    sum += item.price * item.qty;
+    if (item.qty <= 0) continue;
+    sum += item.price * item.qty;
   }
-  return sum;
+  return Math.round(sum);
 }
+
+export function isEmpty(items) {
+  return !items || items.every((i) => i.qty <= 0);
+}
diff --git a/src/coupon.js b/src/coupon.js
index 1f2e3d4..9a8b7c6 100644
--- a/src/coupon.js
+++ b/src/coupon.js
@@ -3,7 +3,7 @@ export function apply(total, coupon) {
   if (!coupon) return total;
-  if (coupon.type === 'rate') return total * (1 - coupon.rate);
+  if (coupon.type === 'rate') return Math.floor(total * (1 - coupon.rate));
   if (coupon.type === 'fixed') return Math.max(0, total - coupon.amount);
   return total;
 }
diff --git a/test/cart.test.js b/test/cart.test.js
index 7c6b5a4..2d3e4f5 100644
--- a/test/cart.test.js
+++ b/test/cart.test.js
@@ -20,3 +20,11 @@ test('合計を出す', () => {
   expect(total([{ price: 100, qty: 2 }])).toBe(200);
 });
+
+test('数量が0の品は数えない', () => {
+  expect(total([{ price: 100, qty: 0 }, { price: 50, qty: 1 }])).toBe(50);
+});
+
+test('空のカート', () => {
+  expect(isEmpty([])).toBe(true);
+});
~~~~
