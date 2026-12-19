# PokeCatch Check Team (web)

Trang web tĩnh để tự xếp đội và kiểm tra tỉ lệ thắng boss trong PokeCatch. Không cần bản lưu, không gửi dữ liệu đi đâu: toàn bộ mô phỏng chạy trong Web Worker trên trình duyệt người dùng, bằng runtime chiến đấu trích từ bundle game (dùng với sự cho phép của dev game).

## Cách dùng

1. Chọn **Vùng → Boss → Cấp** (Thường, Elite I–V, Shiny sau Elite V; Legend Mega Raid có thêm Bắt thường / Bắt shiny). Có cả Pokémon League Elite và World Boss.
2. Nhập **Buff shiny theo vùng (%)** cho 6 vùng Kanto, Johto, Hoenn, Sinnoh, Unova, Kalos: buff chỉ số từ Pokédex shiny của vùng đó, bội số của 2, từ 0 đến 20. Như game, mỗi Pokémon shiny nhận buff của vùng nó thuộc về (Mega/Primal tính theo dạng gốc). Pokémon thường không được buff. Vùng của mỗi con hiện trong dropdown và trên ô.
3. Gõ tên hoặc số dex vào ô tìm kiếm, chọn trong dropdown (chuột hoặc ↑ ↓ Enter). Danh sách có mọi dạng trong game, mỗi dạng một dòng thường và một dòng ✨ Shiny: Mega, Legendary, Legend Mega, Primal… Gõ thêm chữ `shiny` để chỉ hiện bản shiny.
4. Kéo thanh tên của một ô sang ô khác để đổi chỗ (chạy cả chuột lẫn cảm ứng). Nút × để xóa.
5. Mỗi con mặc định **Lv 100, R5, không Taste**. Có thể đổi Level, Rank, và Taste: 1 chỉ số giảm (−20%), tối đa 2 chỉ số tăng, mỗi chỉ số mức 0–25. Tổng mức tăng không vượt 20% như luật game.
6. Bấm **Check**. Kết quả: tỉ lệ thắng, số thắng/tổng lượt, khoảng tin cậy Wilson 95%, **thời gian trung bình các lượt thắng** (theo tốc độ nhanh nhất của game), và chỉ số từng con như game hiển thị.
7. **Sao chép link đội** tạo link chứa boss và đội để gửi cho người khác. Trang cũng tự nhớ đội lần trước trong trình duyệt.

Luật đội được kiểm tra theo hàm của game: tối đa 1 Mega/Primal, không trùng Pokémon (cùng dạng và cùng shiny), các cặp game cấm chung đội, trận Elite không cho trùng loài và giới hạn số Legendary/Mythical.

Giả định của mô phỏng: bộ chiêu đầy đủ, thiết lập tự đổi Pokémon mặc định của game, thời tiết và buổi trong ngày tại lúc bấm Check, boss và cấp đã chọn coi như đã mở khóa. Tỉ lệ thắng là ước lượng Monte Carlo, không phải bảo đảm.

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

## Cấu trúc

| File | Vai trò |
|---|---|
| `index.html`, `style.css`, `app.js` | Giao diện: chọn boss, tìm Pokémon, 6 ô kéo thả, hiển thị kết quả |
| `worker.js` | Web Worker nạp dữ liệu và chạy mô phỏng |
| `check-engine.js` | Dựng bản lưu giả từ đội người dùng, kiểm tra luật đội, chạy các lượt, đo thời gian lượt thắng |
| `data/` | Bản sao nguyên vẹn từ PokeCatch Helper: `boss-runtime.js`, `legend-current-runtime.js`, `team-engine.js`, `legend-engine.js`, `pokemon.js`, `game-labels.js`, `kalos-labels.js` |
| `icons/` | Icon Pokémon |

## Cập nhật khi game ra bản mới

1. Trong thư mục PokeCatch Helper, chạy lại các script trích xuất như README của helper hướng dẫn.
2. Chép đè các file trong `data/` bằng bản mới (cùng tên) và chép thêm icon mới vào `icons/` nếu có.
3. Chạy thử trên máy, rồi đẩy lên GitHub.

`check-engine.js` chỉ dùng API công khai của engine (`createTeamEngine`, `createLegendEngine`, `trial`, `leagueTrial`, `normalize`) và hàm của game (`Game.makeMon`, `beingOf`, `speciesOf`, `teamApart`, `statsOf`), nên thường không phải sửa khi cập nhật dữ liệu.
