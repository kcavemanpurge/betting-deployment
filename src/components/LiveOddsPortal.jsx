*** Begin Patch
*** Update File: src/components/LiveOddsPortal.jsx
@@
           body: JSON.stringify({
-            slipId,
-            userId,
+            idempotencyKey: slipId,
             marketType,
             stakeAmount: stake,
             oddsOrMultiplier: combinedOdds,
@@
-        if (res.ok && (data.ok || data.success)) {
+        if (res.ok && data.ok) {
*** End Patch