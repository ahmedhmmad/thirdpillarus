# Test a distribution with two cards

Use the staging dashboard and the staging Field APK in the same country. Field Practice has its own offline data. Its cards will not match a newly created distribution.

## Set up in the dashboard

1. Pick a staging-only program and location with no real funding or notification recipients. Use two active synthetic households, DEMO Alpha and DEMO Beta, with no real contact details. Stop if the workspace contains only real records.
2. Open **Distributions → New distribution** (توزيع جديد). Name it **DEMO – Food parcels – QR test**. Schedule it for today in the selected country, per household, one food parcel each. Complete the required program, funding, location and disclaimer fields with test values. Save.
3. Open **Add beneficiaries** (إضافة مستفيدين). Add only Alpha and Beta. Verify the two rows before issuing cards.
4. Select **Issue and print family cards** (إصدار بطاقات العائلات وطباعتها), **Issue and print cards** (إصدار البطاقات وطباعتها), then **Issue the cards** (إصدار البطاقات). Keep the page open on another screen or print at 100%. Reloading loses the printable codes. Reissuing replaces the earlier distribution cards.
5. On Android, open **الركيزة الثالثة**, sign in to the same country, refresh, then download the distribution after issuing the cards. If the download fails, record the error without sharing a QR or credentials. Check the deployed Field API and schema before retrying.

## Expected results

| Action | Check |
| --- | --- |
| Scan Alpha from the computer screen while online | The correct household appears. Scanning alone does not confirm a handover. |
| Confirm Alpha using the test receipt workflow, then scan again | One collection is recorded. The second scan flags the previous collection. |
| Disconnect the test phone after download and scan Beta | The cached list identifies Beta. A confirmed handover waits in the local queue. |
| Reconnect and sync | Verify both households on the dashboard, exactly one collection each. Check for pending files before signing out. |

## How a QR works

The dashboard calls `POST /api/distributions/:id/tokens` and renders the returned random token as the QR. The QR carries no name, aid amount or ID number. The printed card can separately show a name and reference. Keep the whole card private. The server stores a SHA-256 hash for lookup. From Android build 5, an online scan submits only the lowercase SHA-256 digest as tokenHash to `POST /api/distributions/:id/scan`. Deploy the compatible staging API before online tests. Older APIs may reject the hash with HTTP 422. Never retry with a raw card. Offline, the phone hashes it and compares it with the downloaded data. Refresh after card changes because a disconnected phone can have stale results.

## تجربة سريعة

أنشئ توزيعًا تجريبيًا لأسرتين وهميتين فقط. أصدر البطاقات من صفحة التوزيع واتركها مفتوحة على الكمبيوتر. نزّل التوزيع على الهاتف بعد إصدار البطاقات. امسح البطاقة الأولى وأكّد التسليم التجريبي ثم امسحها مرة أخرى للتحقق من التنبيه إلى التكرار. افصل الإنترنت وجرّب البطاقة الثانية، ثم أعد الاتصال وزامن البيانات. تحقّق من تسجيل تسليم واحد لكل أسرة. لا تستخدم بيانات أسر حقيقية ولا تشارك صور البطاقات.
