# 個人工作臺（PWA）

待辦與例行事項、供應商／分包商應付款、進度款與保留金、筆記。可離線使用，不需伺服器或任何開發工具。

## 部署到 GitHub Pages（用瀏覽器即可）
1. 到 github.com 建立新的 repository（例如 `workbench`）。免費帳戶需選 **Public**。
2. 按 **Add file → Upload files**，把解壓後的所有檔案拖進去（要放在最外層，不要多一層資料夾），按 **Commit changes**。
3. **Settings → Pages** → Source 選 **Deploy from a branch** → `main`、`/ (root)` → **Save**。
4. 等一兩分鐘，網址是 `https://<你的帳號>.github.io/workbench/`。

## 安裝到 Android
用 Chrome 開啟上述網址 → 右上角 ⋮ → **安裝應用程式**（或「加到主畫面」）。

## 資料與私隱
- 資料只存在手機瀏覽器內，不會上傳到 GitHub。Public repository 公開的只是程式碼。
- **不要**把備份檔或 CSV 上傳到 repository。
- 清除瀏覽器資料會刪掉紀錄，請定期按右上角的下載圖示匯出備份。
- 換手機或電腦不會自動同步，用匯出／匯入搬移。
- 同一個 `<帳號>.github.io` 下的其他網頁可以讀到這些資料，不要在同帳號放不信任的程式。

## 限制
- 沒有推播通知：到期事項在打開 app 時顯示。
- 不連接 SQL Account；CSV 可用 Excel 開啟核對。
- 保留金 = 核證金額（未填則用申請金額）× 保留金 %，狀態為「已提交」時不計。合約若設有保留金上限，需自行調整百分比。

## 更新
重新上傳修改過的檔案即可，手機下次連網開啟時取得新版。
