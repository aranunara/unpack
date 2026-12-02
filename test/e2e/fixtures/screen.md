<!-- 画面の e2e の見本。作り話です。1行目の source は e2e が一時リポジトリのコミットで書き換える。 -->
<!-- source: repo=example/shop base=BASE head=HEAD -->

# 在庫の発注の見直し

<!-- topic: 発注点の計算 | 発注点は、1日の平均の出荷と仕入れの日数から出す | 用語: 発注点 -->

発注点は、1日の平均の出荷に、仕入れにかかる日数を掛けて出します。
計算は下の抜粋の 2〜3行で行っています。

~~~~js src/reorder.js:1
export function reorderPoint(daily, leadDays) {
  const base = daily * leadDays;
  return Math.ceil(base * 1.2);
}
~~~~

<!-- note 1.2 は、欠品を避けるための余裕の倍率です。 -->

<!-- topic: 変えたこと | 余裕の倍率を 1.1 から 1.2 にした -->

==余裕の倍率を 1.2 にしました。==
発注点が少し上がります。

~~~~diff src/reorder.js
@@ -1,4 +1,4 @@
 export function reorderPoint(daily, leadDays) {
   const base = daily * leadDays;
-  return Math.ceil(base * 1.1);
+  return Math.ceil(base * 1.2);
 }
~~~~

<!-- topic: 次にすること | 店ごとに倍率を変えられるようにする -->

次は、発注点の倍率を店ごとに変えられるようにします。
売れ行きの波が大きい店ほど、倍率を上げます。
