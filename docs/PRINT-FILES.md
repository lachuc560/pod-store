# File in: anh cần đưa gì và đưa thế nào

> **Chưa giao cho designer.** Khổ in chưa được so với file mẫu của Merchize (việc 2.4, 2.5), nên kích thước còn có thể đổi.

## Danh sách file cần có

```bash
pnpm catalog:print-guide
```

Lệnh tạo ra trong `logs/print-guide/`:

- `files.csv`: tên file, kích thước px, khổ in theo từng size, và phần chữ phải để trống.
- `<mẫu>__<sản phẩm>.jpg`: ảnh sản phẩm có vẽ khung. File PNG phủ đúng khung lớn nhất trong ảnh.
- `sheet-0.jpg` đến `sheet-4.jpg`: xem nhanh tất cả.

Năm sản phẩm in ảnh khách (`photo-mug`, `photo-ornament`, `photo-blanket`, `photo-plaque`, `photo-tshirt`) không có trong danh sách, vì chỉ in ảnh và chữ của khách. Designer không phải làm file cho chúng.

## Quy tắc của một file in

- PNG nền trong suốt, đúng tỉ lệ khung, đủ px như trong `files.csv`.
- Chỉ có hình vẽ. Tên, ngày, câu chữ của khách do web tự in đè lên, nên để trống chỗ đó.
- Mẫu nhiều size dùng chung một file. Web tự cắt phần cần cho từng size. Canvas và chăn có size dài hơn ảnh, nên nền phải kéo tới mép khung.
- Cốc: file là vòng in quanh thân, 8.5 x 3.5 in cho 11 oz và 9 x 4 in cho 15 oz. Mặt khách thấy trên ảnh nằm ở khoảng 3/4 chiều ngang, không phải chính giữa.
- Cốc hoa và chăn trái tim: mỗi số lượng là một file, ví dụ `bunch-1.png` đến `bunch-6.png`, `hearts-2.png` đến `hearts-8.png`.

## Gắn file vào web

Bỏ tất cả PNG vào một thư mục, đặt tên như trong `files.csv`. Kiểm trước, chưa ghi gì:

```bash
pnpm catalog:attach-art --from ~/Desktop/print-files
```

Ghi thật (một file sai thì không file nào được ghi):

```bash
pnpm catalog:attach-art --from ~/Desktop/print-files --write
```

Rồi đưa lên web:

```bash
pnpm catalog:import:live
```

## Khi có số đo thật từ nhà in

Khổ in hiện là số mẫu. Sửa `print_area` trong `data/templates/<sản phẩm>.json`: `width_in`, `height_in`, `dpi`, và `sizes` cho từng size. `"shape": "long-side"` nghĩa là size tính theo cạnh dài nhất, cạnh kia theo hình dạng sản phẩm trong ảnh (biển gỗ, móc khoá, đèn). Sửa xong chạy lại `pnpm catalog:print-guide`, vì kích thước file cần có thể đổi.
