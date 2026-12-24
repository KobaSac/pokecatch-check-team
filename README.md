# PokeCatch Check Team (web)

Trang web tĩnh để tự xếp đội và kiểm tra tỉ lệ thắng boss trong PokeCatch. Không cần bản lưu, không gửi dữ liệu đi đâu: toàn bộ mô phỏng chạy trong Web Worker trên trình duyệt người dùng, bằng runtime chiến đấu trích từ bundle game (dùng với sự cho phép của dev game).

## Cách dùng

**Buff shiny theo vùng (%)** nằm trên cùng, dùng chung cho cả hai tab vì nó đi theo tài khoản. Nhập cho 6 vùng Kanto, Johto, Hoenn, Sinnoh, Unova, Kalos: bội số của 2, từ 0 đến 20. Như game, mỗi Pokémon shiny nhận buff của vùng nó thuộc về (Mega/Primal tính theo dạng gốc); Pokémon thường không được buff.

Chọn đội (cả hai tab giống nhau): gõ tên hoặc số dex vào ô tìm kiếm, chọn trong dropdown (chuột hoặc ↑ ↓ Enter). Danh sách có mọi dạng trong game, mỗi dạng một dòng thường và một dòng ✨ Shiny. Gõ thêm chữ `shiny` để chỉ hiện bản shiny. Kéo thanh tên để đổi chỗ, nút × để xóa một con, nút **Xóa tất cả** ở góc khung Đội hình để bỏ cả đội ngay (con trong My PC vẫn ở lại PC). Mỗi con mặc định **Lv 100, R5, không Taste**; Taste là 1 chỉ số giảm (−20%) và tối đa 2 chỉ số tăng mức 0–25, tổng tăng không vượt 20%.

**Xuất / Nhập dữ liệu** (góc trên phải): *Xuất dữ liệu* tải về một file `.json` chứa My PC, các đội đã lưu, buff shiny và đội đang xếp. *Nhập dữ liệu* nạp lại file đó, ví dụ để chuyển sang máy hoặc trình duyệt khác. Khi nhập, toàn bộ dữ liệu hiện tại bị thay bằng nội dung file (có hỏi xác nhận trước).

### Tab My PC

Danh sách những con bạn hay dùng, hiện dạng lưới icon (✨ shiny, R = rank, chấm vàng = có Taste, Lv chỉ hiện khi khác 100). Thêm bằng ô tìm kiếm; bấm một icon để mở popup sửa Level, Rank, Taste, ghi chú hoặc xóa (tự lưu). Mỗi dạng có tối đa một con thường và một con shiny (Garchomp và Mega Garchomp là hai dạng khác nhau). Con nào đã có trong PC thì dropdown ở hai tab đội hiện bản PC của nó (xếp lên đầu) thay cho dòng thường của con đó.

Ở hai tab đội, các con trong PC hiện đầu dropdown với nhãn **PC**. Chọn con PC thì ô đội *liên kết* với PC: sửa trong ô là sửa trong PC và mọi đội đang dùng nó. Chọn dạng chưa có trong PC thì là ô tạm, sửa không ảnh hưởng PC; nút **Lưu vào PC** biến nó thành con trong PC. Xóa một con khỏi PC sẽ bỏ nó ra khỏi các đội đang xếp. Đội đã Save là bản chụp, không đổi theo PC.

### Tab Boss Legend

1. Chọn **Vùng → Boss → Cấp** (Thường, Elite I–V, Shiny sau Elite V; Genesect Drive chỉ có Thường và Shiny; Legend Mega Raid có thêm Bắt thường / Bắt shiny). Có cả Pokémon League Elite và World Boss.
2. Xếp tối đa 6 Pokémon, bấm **Check**. Kết quả: tỉ lệ thắng, khoảng tin cậy Wilson 95%, thời gian trung bình các lượt thắng (tốc độ nhanh nhất của game) và chỉ số từng con.
3. Bấm **Save đội này** để lưu thành một dòng trong bảng **Đội đã lưu** cuối tab (boss, cấp, đội, tỉ lệ thắng, thời gian thắng trung bình). Nút **Mở** đưa đội và boss về khung chỉnh, **Xóa** để bỏ.

Luật đội theo hàm của game: tối đa 1 Mega/Primal, không trùng Pokémon, các cặp game cấm chung đội, trận Elite không cho trùng loài và giới hạn số Legendary/Mythical. Giả định: bộ chiêu đầy đủ, tự đổi Pokémon mặc định, thời tiết và buổi trong ngày lúc bấm Check.

### Tab Underground

1. Chọn **Biome** (Flooded, Volcanic, Crystals, Shadowy, Ancients, Tunnels) và **tầng xuất phát**.
2. Xếp đúng 3 Pokémon, bấm **Check** (mặc định 100 chuyến). Kết quả: số tầng trung bình, khoảng 10%–90%, thời gian chuyến trung bình (thời gian thật trong game), thưởng trung bình mỗi chuyến (Pokédollars, Shard, Geode theo bậc, hóa thạch) và chỉ số từng con.
3. Bấm **Save đội này** để lưu vào bảng **Đội đã lưu theo biome** (6 cột) ở cuối tab, sắp theo số tầng. Nút **Mở** đưa đội về khung chỉnh để check lại, **Xóa** để bỏ.

Chỉ áp luật mà game kiểm tra khi gửi đội Underground (đủ 3 con, con được phép đi). Mô phỏng gọi đúng hàm mô phỏng chuyến Underground của game, giả định tài khoản đã xong cốt truyện mọi vùng (quyết định nhóm Pokémon gặp trong hầm).

### Tab Candy Factory

1. Chọn **Hệ hôm nay**. Hệ do server game chọn mỗi ngày nên trang không tự biết: mở Candy Factory trong game để xem rồi chọn đúng hệ đó.
2. Xếp tối đa 6 Pokémon, bấm **Check** (mặc định 30 lượt). Kết quả: số tầng trung bình vượt qua, khoảng 10%–90%, thời gian lượt trung bình (tốc độ nhanh nhất), thưởng trung bình mỗi lượt (Exp. Candy XL / Big, Rare Candy), đội tầng 1 của ngày đó và chỉ số từng con.

Game random đội đối thủ của từng tầng theo ngày, nên cùng một hệ nhưng mỗi ngày gặp đối thủ khác nhau. Khi bấm Check, trang lấy đúng ngày của game lúc đó (ngày theo giờ Paris, như `Raids.dateKey` của game). Sang ngày mới cần check lại. Mô phỏng gọi đúng `CandyRun` và `Adventure.startTower` của game: chạy từ tầng 1, level trên 100 tính là 100, trại hồi máu mỗi 5 tầng, giả định đã xong cốt truyện mọi vùng (quyết định nhóm Pokémon đối thủ). Game không có tầng cuối; mô phỏng dừng ở tầng 500. Luật đội như trận boss thường: tối đa 1 Mega/Primal, không trùng Pokémon, các cặp game cấm chung đội.

Trang tự nhớ buff, đội của các tab và các đội đã lưu trong trình duyệt (localStorage), không gửi đi đâu.

## Chạy thử trên máy

Worker không chạy khi mở file trực tiếp (`file://`), cần một server tĩnh:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Rồi mở http://127.0.0.1:8765/.

## Đưa lên GitHub Pages

1. Tạo repo mới trên GitHub, đẩy toàn bộ thư mục này lên nhánh `main` (giữ file `.nojekyll`).
2. Vào **Settings → Pages**, mục **Build and deployment** chọn **Deploy from a branch**, nhánh `main`, thư mục `/ (root)`.
3. Vài phút sau trang có ở `https://<tên-tài-khoản>.github.io/<tên-repo>/`.

**Mỗi lần đưa bản mới lên, đổi số phiên bản `?v=…` trong `index.html`** (ở `favicon.ico`, `style.css`, `icons/sheet.js`, `app.js`; ví dụ `2026-12-21a` → `2026-12-22a`). `app.js` chuyển số này cho `worker.js`, worker gắn nó vào mọi file nó nạp (`data/*`, `check-engine.js`). Nếu quên đổi, trình duyệt của người dùng có thể dùng lẫn file cũ trong cache với file mới, khiến trang lỗi và không bấm được gì.

Trên Cloudflare Pages, file `_headers` cho trình duyệt giữ các file JS/CSS, `data/*`, `icons/*` tới 1 năm mà không hỏi lại (chỉ `index.html` được hỏi lại mỗi lần mở trang). Vì vậy việc đổi `?v=…` là **bắt buộc**: quên đổi thì người dùng cũ sẽ dùng file cũ rất lâu. Ảnh `icons/*.png` đã có `?v=` riêng do `tools/build-icon-sheets.py` tự sinh. Nếu thêm file mới vào trang, hãy nạp nó kèm `?v=`. GitHub Pages bỏ qua file `_headers`.

## Cấu trúc

| File | Vai trò |
|---|---|
| `index.html`, `style.css`, `app.js` | Giao diện: chọn boss, tìm Pokémon, 6 ô kéo thả, hiển thị kết quả |
| `worker.js` | Web Worker nạp dữ liệu và chạy mô phỏng |
| `check-engine.js` | Dựng bản lưu giả từ đội người dùng, kiểm tra luật đội, chạy các lượt Boss Legend, các chuyến Underground (`Underground.simulate` của game) và các lượt Candy Factory |
| `data/` | Bản sao nguyên vẹn từ PokeCatch Helper: `boss-runtime.js`, `legend-current-runtime.js`, `special-runtime.js` (Candy Factory), `team-engine.js`, `legend-engine.js`, `pokemon.js`, `game-labels.js`, `kalos-labels.js` |
| `icons/` | Icon Pokémon gộp thành 2 sprite sheet: `normal.png`, `shiny.png`, vị trí từng icon trong `sheet.js`. Trang chỉ tải 2 ảnh thay vì ~1.800 file lẻ |
| `tools/build-icon-sheets.py` | Tải icon của game (cùng đường dẫn và mã `?i=` mà game dùng), cắt sát hình và dựng lại 3 file trong `icons/` |

## Cập nhật khi game ra bản mới

1. Trong thư mục PokeCatch Helper, chạy lại các script trích xuất như README của helper hướng dẫn.
2. Chép đè các file trong `data/` bằng bản mới (cùng tên).
3. Nếu game đổi icon (đổi `a.ICON_REV`) hoặc thêm Pokémon: sửa `REVISION` trong `tools/build-icon-sheets.py`, lấy danh sách id từ `CheckEngine.catalog().pokemon` ra một file JSON rồi chạy:

   ```sh
   python3 tools/build-icon-sheets.py ids.json /tmp/pokecatch-icon-cache
   ```

   Script không cần thư viện ngoài. Xóa thư mục cache để tải lại toàn bộ.
4. Chạy thử trên máy, rồi đẩy lên GitHub.

`check-engine.js` chỉ dùng API công khai của engine (`createTeamEngine`, `createLegendEngine`, `trial`, `leagueTrial`, `normalize`) và hàm của game (`Game.makeMon`, `beingOf`, `speciesOf`, `teamApart`, `statsOf`, `Underground.simulate`, `Underground.lootSum`, `Underground.why`), nên thường không phải sửa khi cập nhật dữ liệu.
