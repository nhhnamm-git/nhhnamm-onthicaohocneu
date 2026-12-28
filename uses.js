/* ============================================================================
   uses.js — Hướng dẫn sử dụng & Tóm tắt chức năng (BẢN GỘP)
   ----------------------------------------------------------------------------
   - Thuần JavaScript ES6+, không sửa HTML/CSS gốc, chỉ cần thêm:
       <script src="uses.js"></script>
   - File này gộp đầy đủ tính năng của 2 phiên bản trước đó, KHÔNG bớt tính
     năng nào:
       1) Nút "Hướng dẫn sử dụng" LUÔN hiển thị ngay khi trang tải xong,
          không phụ thuộc trạng thái đăng nhập — được chèn vào .topbar-right,
          ngay trước khu vực tên người dùng (#userBadge). Đây là lối vào
          chính, đảm bảo mọi người dùng (kể cả chưa đăng nhập) đều thấy được.
       2) Đồng thời, khi #userBadge xuất hiện/hiển thị (đã đăng nhập), khu
          vực avatar/tên đó cũng được gắn thêm một dropdown nhỏ với mục
          "Hướng dẫn sử dụng" để bấm thẳng vào label tên vẫn mở được hướng
          dẫn — giữ nguyên trải nghiệm của bản dropdown gốc.
       Cả 2 lối vào đều mở chung một modal duy nhất, tránh trùng lặp nội
       dung và dữ liệu.
   - Nội dung hướng dẫn bao trùm toàn bộ chức năng hiện có của website, chia
     đúng theo các nhóm trong sidebar (Tổng quan / Học tập / Phân tích / Hệ
     thống) cộng thêm nhóm "Tiện ích mở rộng" (các module nạp thêm bằng JS
     riêng: Đọc báo, Khóa học video, Chấm luận AI, Khỉ AI Chatbot, Bảng xếp
     hạng...).
   ============================================================================ */

(function () {
    'use strict';

    /* ============================================================
     * 1. CSS cho Modal Hướng dẫn sử dụng + Nút cố định + Dropdown
     * ============================================================ */
    const style = document.createElement('style');
    style.id = 'user-guide-styles';
    style.innerHTML = `
        #userGuideModal .modal-box {
            max-width: 760px;
            max-height: 85vh;
            overflow-y: auto;
            text-align: left;
        }
        .ug-section { margin-bottom: 22px; }
        .ug-section:last-of-type { margin-bottom: 0; }
        .ug-section-tag {
            display: inline-block;
            font-size: 10.5px;
            font-weight: 800;
            letter-spacing: .4px;
            text-transform: uppercase;
            color: var(--accent-2);
            background: rgba(6, 182, 212, 0.12);
            padding: 3px 9px;
            border-radius: 6px;
            margin-bottom: 8px;
        }
        .ug-section h4 {
            font-size: 15.5px;
            font-weight: 800;
            color: var(--text-main);
            margin-bottom: 8px;
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .ug-section h4 i { color: var(--accent); width: 18px; text-align: center; }
        .ug-section p, .ug-section ul {
            font-size: 13.5px;
            color: var(--text-main);
            line-height: 1.65;
        }
        .ug-section > p.ug-desc { color: var(--text-muted); margin-bottom: 6px; }
        .ug-section ul { padding-left: 20px; margin-top: 4px; }
        .ug-section li { margin-bottom: 7px; }
        .ug-section li b { color: var(--text-main); }
        .ug-divider {
            border: none;
            border-top: 1px dashed var(--card-border);
            margin: 18px 0;
        }
        .ug-highlight {
            background: rgba(245, 158, 11, 0.1);
            border-left: 3px solid var(--warning);
            padding: 10px 14px;
            border-radius: 6px;
            font-size: 13px;
            line-height: 1.55;
            color: #b45309;
            margin-top: 10px;
        }
        [data-theme="dark"] .ug-highlight { color: #fcd34d; }
        .ug-admin-note {
            background: rgba(20, 120, 212, 0.08);
            border-left: 3px solid var(--accent);
            padding: 10px 14px;
            border-radius: 6px;
            font-size: 13px;
            line-height: 1.55;
            color: var(--text-main);
            margin-top: 10px;
        }

        /* ---- Nút "Hướng dẫn sử dụng" cố định trên topbar (luôn hiển thị) ---- */
        #userGuideBtn {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            padding: 8px 14px;
            border-radius: var(--radius-sm);
            border: 1px solid var(--card-border);
            background: var(--card-bg-solid);
            color: var(--text-main);
            font-size: 13px;
            font-weight: 700;
            font-family: inherit;
            cursor: pointer;
            transition: var(--trans);
            white-space: nowrap;
        }
        #userGuideBtn i { color: var(--accent); }
        #userGuideBtn:hover { border-color: var(--accent); color: var(--accent); }

        @media (max-width: 600px) {
            #userGuideBtn span { display: none; }
            #userGuideBtn { padding: 8px 10px; }
        }

        /* ---- Dropdown gắn tại user-badge trên header (lối vào phụ) ---- */
        #userBadge {
            position: relative;
            cursor: pointer;
            user-select: none;
        }
        #userBadge .ug-caret {
            margin-left: 6px;
            font-size: 10px;
            color: var(--text-muted);
            transition: transform .2s ease;
        }
        #userBadge.ug-open .ug-caret { transform: rotate(180deg); }
        .ug-dropdown {
            position: absolute;
            top: calc(100% + 10px);
            right: 0;
            min-width: 200px;
            background: var(--card-bg-solid);
            border: 1px solid var(--card-border);
            border-radius: var(--radius-md);
            box-shadow: var(--shadow-lg);
            padding: 6px;
            z-index: 500;
            display: none;
            opacity: 0;
            transform: translateY(-6px);
            transition: opacity .18s ease, transform .18s ease;
        }
        .ug-dropdown.show { display: block; opacity: 1; transform: translateY(0); }
        .ug-dropdown-item {
            display: flex;
            align-items: center;
            gap: 10px;
            width: 100%;
            padding: 10px 12px;
            border: none;
            background: transparent;
            color: var(--text-main);
            font-size: 13.5px;
            font-weight: 600;
            font-family: inherit;
            border-radius: var(--radius-sm);
            cursor: pointer;
            transition: var(--trans);
            text-align: left;
        }
        .ug-dropdown-item:hover { background: rgba(20,120,212,0.12); color: var(--accent); }
        .ug-dropdown-item i { width: 16px; text-align: center; color: var(--accent); }

        @media (max-width: 600px) {
            .ug-dropdown { right: -10px; }
        }
    `;
    document.head.appendChild(style);

    /* ============================================================
     * 2. Nội dung Modal — Tóm tắt TOÀN BỘ chức năng của website
     * ============================================================ */
    const modalHtml = `
        <div class="modal-overlay" id="userGuideModal">
            <div class="modal-box">
                <h3 style="font-size: 19px; font-weight: 800; margin-bottom: 18px; text-align: center; color: var(--text-main);">
                    <i class="fa-solid fa-compass" style="color: var(--accent);"></i> Tóm tắt chức năng &amp; Hướng dẫn sử dụng
                </h3>

                <!-- ====== TÀI KHOẢN & PHÂN QUYỀN ====== -->
                <div class="ug-section">
                    <span class="ug-section-tag">Tài khoản</span>
                    <h4><i class="fa-brands fa-google"></i> Đăng nhập &amp; Phân quyền</h4>
                    <ul>
                        <li><b>Đăng nhập bằng Google:</b> Toàn bộ tiến trình học được gắn với tài khoản Google của bạn, không phụ thuộc vào trình duyệt hay thiết bị đang dùng.</li>
                        <li><b>Vai trò User / Admin:</b> Mỗi tài khoản được cấp một vai trò hiển thị ngay tại khu vực tên trên header. Admin có thêm quyền chia sẻ đề cho toàn bộ người dùng và cập nhật trực tiếp 300 câu hỏi gốc.</li>
                        <li><b>Đăng xuất &amp; Reset:</b> Nút <i class="fa-solid fa-right-from-bracket"></i> để đăng xuất, nút <i class="fa-solid fa-trash-can"></i> trên header để xoá nhanh dữ liệu học tập trên thiết bị hiện tại.</li>
                    </ul>
                </div>

                <hr class="ug-divider">

                <!-- ====== TỔNG QUAN ====== -->
                <div class="ug-section">
                    <span class="ug-section-tag">Tổng quan</span>
                    <h4><i class="fa-solid fa-gauge-high"></i> Dashboard</h4>
                    <ul>
                        <li>Tổng hợp nhanh các chỉ số học tập quan trọng: số câu đã làm, độ chính xác, số phần đã hoàn thành...</li>
                        <li>4 biểu đồ trực quan: <b>Tỷ lệ Đúng/Sai</b>, <b>Điểm số từng phần</b>, <b>Tiến bộ theo ngày</b> và <b>Radar kỹ năng theo phần</b> giúp nhận diện điểm mạnh/yếu.</li>
                        <li><b>Heatmap 90 ngày:</b> Bản đồ nhiệt hiển thị mức độ chăm chỉ ôn luyện theo từng ngày, càng đậm màu càng luyện tập nhiều.</li>
                    </ul>
                </div>

                <hr class="ug-divider">

                <!-- ====== HỌC TẬP ====== -->
                <div class="ug-section">
                    <span class="ug-section-tag">Học tập</span>
                    <h4><i class="fa-solid fa-graduation-cap"></i> Luyện đề &amp; Ôn tập</h4>
                    <ul>
                        <li><b>Danh sách phần:</b> Ngân hàng câu hỏi được tự động chia thành các phần nhỏ (30/40/50/60 câu tuỳ chọn) để luyện tập từng bước.</li>
                        <li><b>Làm bài:</b> Trả lời trắc nghiệm với đồng hồ đếm ngược 90 giây/câu, bản đồ câu hỏi (qmap) để nhảy nhanh giữa các câu, đánh dấu <i class="fa-regular fa-star"></i> câu khó ngay trong lúc làm, và xem giải thích chi tiết (35 giây) ngay sau khi trả lời.</li>
                        <li><b>Kết quả:</b> Sau khi nộp bài, hệ thống chấm điểm/10, hiển thị số câu đúng/sai, thời gian làm bài, độ chính xác và cho phép làm lại hoặc chuyển thẳng sang ôn câu sai.</li>
                        <li><b>Ôn câu sai:</b> Gom toàn bộ các câu từng trả lời sai, lọc theo 7/30/90 ngày gần nhất hoặc tất cả, rồi ôn lại theo bộ riêng.</li>
                        <li><b>Câu yêu thích:</b> Danh sách các câu bạn đã tự đánh dấu (⭐) vì thấy khó hoặc cần ôn thêm.</li>
                    </ul>
                </div>

                <div class="ug-section">
                    <h4><i class="fa-solid fa-file-import"></i> Đề tự tạo &amp; Đề cộng đồng</h4>
                    <ul>
                        <li><b>Tạo đề từ JSON:</b> Tải lên file <code>questions.json</code> (id/question/options/answer) để tạo một đề luyện thi riêng, không ảnh hưởng tới 300 câu hỏi gốc.</li>
                        <li><b>Tạo đề từ PDF + đáp án Excel:</b> Upload đề thi dạng PDF, tải file mẫu Excel để điền đáp án rồi upload lại; khi làm bài hệ thống tính giờ chung cho toàn bài (dựa trên số câu × 90 giây).</li>
                        <li><b>Đề cộng đồng:</b> Bất kỳ ai cũng có thể tải đề (JSON hoặc PDF + Excel) lên để <b>mọi người dùng khác</b> cùng xem và làm thử; đề gắn tên người tải lên, không ảnh hưởng 300 câu gốc, và chỉ người tải lên hoặc Admin mới xoá được.</li>
                        <li><b>Riêng với Admin:</b> có thêm 2 tuỳ chọn — chia sẻ đề cho <b>TẤT CẢ</b> người dùng, hoặc cập nhật thẳng vào <b>300 câu hỏi gốc</b> (áp dụng ngay cho mọi người, cần thao tác cẩn thận vì sẽ thay thế toàn bộ nội dung hiện tại).</li>
                    </ul>
                </div>

                <hr class="ug-divider">

                <!-- ====== PHÂN TÍCH ====== -->
                <div class="ug-section">
                    <span class="ug-section-tag">Phân tích</span>
                    <h4><i class="fa-solid fa-chart-line"></i> Thống kê &amp; Lịch sử</h4>
                    <ul>
                        <li><b>Thống kê:</b> Xem lại tiến trình học theo <b>Ngày / Tuần / Tháng / Năm</b> kèm biểu đồ cột thay đổi tương ứng.</li>
                        <li><b>Lịch sử học tập:</b> Nhật ký chi tiết từng lần làm bài (ngày, giờ, phần, điểm, đúng/sai, thời gian), có thể tìm kiếm theo tên phần/ngày và sắp xếp theo điểm hoặc thời gian.</li>
                    </ul>
                </div>

                <hr class="ug-divider">

                <!-- ====== HỆ THỐNG ====== -->
                <div class="ug-section">
                    <span class="ug-section-tag">Hệ thống</span>
                    <h4><i class="fa-solid fa-gear"></i> Export &amp; Cài đặt</h4>
                    <ul>
                        <li><b>Export kết quả:</b> Xuất Lịch sử / Câu sai / Câu yêu thích ra file CSV (mở trực tiếp bằng Excel); hoặc dùng nút "In / Lưu PDF báo cáo" để lưu báo cáo dưới dạng PDF qua chức năng in của trình duyệt.</li>
                        <li><b>Cài đặt:</b> Bật/tắt xáo trộn thứ tự câu hỏi và đáp án, chuyển Dark Mode, xem lại thời gian quy định mỗi câu (90 giây) và thời gian đọc giải thích (35 giây), hoặc reset toàn bộ dữ liệu đã lưu trên thiết bị.</li>
                        <li><b>Quản trị (Admin):</b> Duyệt đăng nhập của thành viên mới, phân quyền User/Admin, quản lý và gỡ các đề dùng chung hoặc đề cộng đồng vi phạm.</li>
                    </ul>
                </div>

                <hr class="ug-divider">

                <!-- ====== TIỆN ÍCH MỞ RỘNG (AI & module thêm) ====== -->
                <div class="ug-section">
                    <span class="ug-section-tag">Tiện ích mở rộng</span>
                    <h4><i class="fa-solid fa-robot"></i> AI &amp; Các module bổ sung</h4>
                    <ul>
                        <li><b>Chấm bài luận AI:</b> Tải lên file bài làm, đề bài và rubric chấm điểm; AI (Gemini/Claude) đọc hiểu và chấm điểm, phân tích chi tiết từng câu/đoạn văn kèm nhận xét cải thiện.</li>
                        <li><b>Đọc báo:</b> Module tổng hợp tin tức kinh tế - tài chính theo thời gian thực từ nhiều nguồn báo (VNExpress, CafeF, CafeBiz, VnEconomy, Vietstock...), có tìm kiếm, lọc theo nguồn/thời gian, bookmark và lịch sử đã đọc, tự cập nhật mỗi 60 giây.</li>
                        <li><b>Khóa học (Video):</b> Hệ thống bài giảng video (YouTube/Google Drive) chia theo chuyên đề, tự lưu lại tiến trình xem của bạn.</li>
                        <li><b>Khỉ AI Chatbot:</b> Trợ lý ảo ở góc màn hình, hỗ trợ giải đáp thắc mắc về kiến thức hoặc cách dùng website mọi lúc.</li>
                        <li><b>Bảng xếp hạng (Hall of Fame):</b> Hệ thống tính điểm kinh nghiệm (XP) cùng hơn 40 chỉ số phụ khác, tạo động lực thi đua giữa các học viên.</li>
                    </ul>
                    <div class="ug-highlight">
                        <i class="fa-solid fa-clock"></i> <b>Lưu ý quan trọng:</b> Do cần phân tích dữ liệu lớn hoặc lấy dữ liệu trực tiếp từ hệ thống bên ngoài, <b>thời gian chờ cho "Chấm luận AI" và "Đọc báo" có thể mất khoảng 1 phút</b> ở lần tải đầu tiên. Vui lòng kiên nhẫn khi sử dụng!
                    </div>
                </div>


                <hr class="ug-divider">

                <!-- ====== CÁC MODULE JS RIÊNG THEO DANH SÁCH FILE ====== -->
                <div class="ug-section">
                    <span class="ug-section-tag">Học tập mở rộng</span>
                    <h4><i class="fa-solid fa-layer-group"></i> Flashcard, SRS &amp; Công cụ học tập</h4>
                    <ul>
                        <li><b>Flashcard (flashcard.js):</b> Học từ vựng theo hai mặt thẻ — mặt trước hiển thị từ/câu hỏi, mặt sau hiển thị nghĩa/đáp án. Có thể duyệt bộ thẻ, lật thẻ và ôn tập theo tiến trình của người học. Admin có thể đưa bộ từ vựng lên dùng chung; User có thể tạo và tải bộ thẻ với phạm vi <b>Public</b> (mọi người xem được) hoặc <b>Private</b> (chỉ người tạo xem được), tùy quyền được bật trên hệ thống.</li>
                        <li><b>Ôn tập SRS (srs.js):</b> Khu vực hỗ trợ phương pháp lặp lại ngắt quãng (Spaced Repetition System), giúp người học quay lại các nội dung cần ôn theo mức độ ghi nhớ và lịch ôn được hệ thống thiết lập. Nếu một bộ học chưa bật SRS, người học vẫn có thể sử dụng cách ôn tập thông thường.</li>
                        <li><b>Công cụ học tập (study-tools.js):</b> Tập hợp các tiện ích phục vụ quá trình ôn thi, giúp người học thao tác nhanh với nội dung học và sử dụng các công cụ bổ trợ được website tích hợp.</li>
                        <li><b>Dạng bài / kiểu nội dung (type.js):</b> Module hỗ trợ các kiểu nội dung hoặc dạng bài học được website sử dụng. Tùy từng chuyên mục, cách hiển thị và thao tác có thể khác nhau.</li>
                        <li><b>Đánh dấu nội dung (highlight.js):</b> Hỗ trợ làm nổi bật những phần nội dung quan trọng trong khu vực được tích hợp, giúp người học chú ý và xem lại các ý cần ghi nhớ.</li>
                    </ul>
                </div>

                <div class="ug-section">
                    <span class="ug-section-tag">Cộng đồng &amp; tài liệu</span>
                    <h4><i class="fa-solid fa-users"></i> Đề cộng đồng, tương tác &amp; tài liệu</h4>
                    <ul>
                        <li><b>Quản lý đề cộng đồng (community-plus.js):</b> Xem và quản lý các đề do thành viên chia sẻ; tìm đề, mở đề và sắp xếp đề theo thư mục. Admin có thể tạo, đổi tên và xóa thư mục cũng như phân loại đề. User có thể đưa đề chưa được Admin phân loại vào thư mục có sẵn; User không được thay đổi hoặc xóa phân loại do Admin thiết lập.</li>
                        <li><b>Tài liệu (tailieu.js):</b> Khu vực đọc và tra cứu tài liệu được đăng trên website. Hệ thống có thể ghi nhận hoạt động đọc; Admin có thể xem danh sách người đã đọc và mở từng người để kiểm tra lịch sử các lần đọc khi tính năng theo dõi được bật.</li>
                        <li><b>Tương tác cộng đồng (social.js):</b> Khu vực kết nối người học và hỗ trợ các hoạt động tương tác được website cung cấp, chẳng hạn trao đổi hoặc phản hồi nội dung. Các thao tác cụ thể phụ thuộc quyền truy cập và tính năng đang được kích hoạt.</li>
                    </ul>
                </div>

                <div class="ug-section">
                    <span class="ug-section-tag">Tiến độ &amp; động lực</span>
                    <h4><i class="fa-solid fa-calendar-check"></i> Lịch học, thông báo &amp; Linh Quang</h4>
                    <ul>
                        <li><b>Lịch học (schedule.js):</b> Theo dõi các lịch học hoặc hoạt động ôn tập đã được thiết lập trên hệ thống, giúp người học chủ động sắp xếp thời gian và kiểm tra các lịch sắp diễn ra.</li>
                        <li><b>Thông báo (noti.js):</b> Nhận thông báo về những sự kiện cần chú ý như lịch học sắp diễn ra, cập nhật học tập, hoạt động cộng đồng, kết quả chấm bài hoặc thông tin quản trị. Một số thông báo có thể xuất hiện dưới dạng huy hiệu ở biểu tượng chuông và cửa sổ thông báo.</li>
                        <li><b>Khu rừng học tập (forest.js):</b> Gắn hoạt động học tập với cơ chế tích lũy <b>Linh Quang</b> và phát triển khu rừng/đổi các vật phẩm được hệ thống hỗ trợ. Số liệu và quyền đổi thưởng phụ thuộc dữ liệu được ghi nhận và quy tắc hiện hành; dữ liệu cũ không được mặc định quy đổi nếu hệ thống không hỗ trợ.</li>
                        <li><b>Bảng xếp hạng (leaderboard.js):</b> Theo dõi thành tích và thứ hạng học tập dựa trên điểm kinh nghiệm (XP) cùng các chỉ số mà hệ thống ghi nhận. Đây là công cụ tham khảo để theo dõi quá trình tham gia và tạo động lực học tập.</li>
                        <li><b>Đồng bộ dữ liệu (cloud-data.js):</b> Hỗ trợ đồng bộ dữ liệu học tập với hệ thống đám mây để người dùng tiếp tục sử dụng trên các phiên đăng nhập/thiết bị được hỗ trợ. Hãy chờ quá trình đồng bộ hoàn tất trước khi đóng trang hoặc đăng xuất nếu website đang hiển thị trạng thái đồng bộ.</li>
                    </ul>
                </div>

                <div class="ug-section">
                    <span class="ug-section-tag">Tài khoản &amp; trải nghiệm</span>
                    <h4><i class="fa-solid fa-user-gear"></i> Đăng nhập, hồ sơ &amp; giao diện</h4>
                    <ul>
                        <li><b>Đăng nhập (signin.js):</b> Hỗ trợ luồng đăng nhập và trạng thái truy cập tài khoản. Một số tài khoản mới có thể cần Admin phê duyệt trước khi sử dụng đầy đủ chức năng.</li>
                        <li><b>Thông tin cá nhân (information.js):</b> Cho phép người dùng xem và cập nhật thông tin hồ sơ tại khu vực tài khoản/thông tin cá nhân. Dữ liệu hồ sơ được gắn với tài khoản đang đăng nhập.</li>
                        <li><b>Hiệu ứng tương tác (click-fx.js):</b> Bổ sung hiệu ứng trực quan khi thao tác trên trang nhằm tăng phản hồi giao diện; đây là tiện ích hiển thị, không làm thay đổi kết quả học tập.</li>
                        <li><b>Khỉ AI Chatbot (chatbot.js):</b> Mở trợ lý AI để đặt câu hỏi và nhận hỗ trợ về kiến thức hoặc cách sử dụng website. Nếu có chức năng nhập giọng nói/đọc câu trả lời, người dùng có thể sử dụng các nút tương ứng trong khung chat.</li>
                        <li><b>Quản lý bài luận (essay-grader-edit-delete.js):</b> Hỗ trợ các thao tác quản lý bài luận hoặc kết quả chấm theo quyền được cấp, bổ trợ cho module chấm luận AI. Các thao tác sửa/xóa có thể chỉ dành cho người sở hữu bài hoặc Admin.</li>
                    </ul>
                </div>

                <div class="ug-admin-note">
                    <i class="fa-solid fa-circle-info"></i>
                    <b>Lưu ý:</b> Danh sách trên mô tả vai trò của các module JavaScript được tích hợp trong website. Một số tính năng có thể chỉ hiển thị khi đăng nhập, được Admin cấp quyền, đã có dữ liệu hoặc đã được bật trong phiên bản đang triển khai. Quyền thực tế luôn tuân theo cấu hình ứng dụng và Firestore Rules; nội dung hướng dẫn không tự cấp thêm quyền cho tài khoản.
                </div>

                <div class="modal-actions" style="margin-top: 24px;">
                    <button class="btn btn-primary" id="closeUserGuideBtn" style="width: 100%;"><i class="fa-solid fa-check"></i> Đã hiểu</button>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    /* ============================================================
     * 3. Mở / đóng modal (dùng chung cho cả 2 lối vào)
     * ============================================================ */
    function openModal() {
        const modal = document.getElementById('userGuideModal');
        if (modal) modal.classList.add('show');
    }

    function closeModal() {
        const modal = document.getElementById('userGuideModal');
        if (modal) modal.classList.remove('show');
    }

    function bindModalClose() {
        const modal = document.getElementById('userGuideModal');
        const closeBtn = document.getElementById('closeUserGuideBtn');
        if (closeBtn) closeBtn.addEventListener('click', closeModal);
        if (modal) {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeModal();
            });
        }
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closeModal();
        });
    }

    /* ============================================================
     * 4. LỐI VÀO CHÍNH — Nút "Hướng dẫn sử dụng" cố định trên topbar,
     *    LUÔN hiển thị ngay khi trang tải, KHÔNG phụ thuộc đăng nhập.
     * ============================================================ */
    function injectGuideButton() {
        if (document.getElementById('userGuideBtn')) return true; // đã chèn rồi, tránh trùng lặp

        const topbarRight = document.querySelector('.topbar-right');
        if (!topbarRight) return false; // chưa thấy topbar, thử lại sau

        const btn = document.createElement('button');
        btn.id = 'userGuideBtn';
        btn.type = 'button';
        btn.innerHTML = '<i class="fa-solid fa-circle-info"></i><span>Hướng dẫn sử dụng</span>';
        btn.title = 'Hướng dẫn sử dụng';
        btn.addEventListener('click', openModal);

        // Chèn ngay TRƯỚC khu vực tên user (#userBadge) nếu có, để nằm sát cạnh nó;
        // nếu chưa có (chưa kịp render / chưa đăng nhập) thì chèn vào đầu topbar-right.
        const userBadge = document.getElementById('userBadge');
        if (userBadge) {
            topbarRight.insertBefore(btn, userBadge);
        } else {
            topbarRight.insertBefore(btn, topbarRight.firstChild);
        }
        return true;
    }

    /**
     * .topbar-right luôn có sẵn trong HTML ngay từ đầu (không ẩn), nên bình
     * thường chỉ cần gọi 1 lần là xong. Vẫn thêm MutationObserver dự phòng
     * để tự chèn lại nếu có đoạn code khác trong trang render/ghi đè lại
     * header sau này (ví dụ sau khi đăng nhập xong).
     */
    function watchTopbar() {
        if (injectGuideButton()) return;
        const observer = new MutationObserver(() => {
            if (injectGuideButton()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    /* ============================================================
     * 5. LỐI VÀO PHỤ — Dropdown gắn vào #userBadge (label tên user),
     *    chỉ xuất hiện khi đã đăng nhập / #userBadge hiển thị.
     * ============================================================ */
    function buildDropdown() {
        const dropdown = document.createElement('div');
        dropdown.className = 'ug-dropdown';
        dropdown.id = 'ugDropdown';
        dropdown.innerHTML = `
            <button class="ug-dropdown-item" id="userGuideDropdownBtn">
                <i class="fa-solid fa-circle-info"></i> Hướng dẫn sử dụng
            </button>
        `;
        return dropdown;
    }

    function closeDropdown(userBadge, dropdown) {
        dropdown.classList.remove('show');
        userBadge.classList.remove('ug-open');
    }

    function attachToUserBadge() {
        const userBadge = document.getElementById('userBadge');
        if (!userBadge || userBadge.dataset.ugBound === '1') return false;

        // Thêm mũi tên nhỏ để gợi ý đây là khu vực có thể bấm mở menu.
        const caret = document.createElement('i');
        caret.className = 'fa-solid fa-chevron-down ug-caret';
        userBadge.appendChild(caret);

        const dropdown = buildDropdown();
        userBadge.appendChild(dropdown);
        userBadge.dataset.ugBound = '1';

        userBadge.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = dropdown.classList.contains('show');
            if (isOpen) {
                closeDropdown(userBadge, dropdown);
            } else {
                dropdown.classList.add('show');
                userBadge.classList.add('ug-open');
            }
        });

        dropdown.querySelector('#userGuideDropdownBtn').addEventListener('click', (e) => {
            e.stopPropagation();
            closeDropdown(userBadge, dropdown);
            openModal();
        });

        // Bấm ra ngoài để đóng dropdown.
        document.addEventListener('click', (e) => {
            if (!userBadge.contains(e.target)) closeDropdown(userBadge, dropdown);
        });

        return true;
    }

    /**
     * #userBadge có thể bị ẩn (style="display:none;") lúc trang vừa tải, và chỉ
     * được hiện ra sau khi đăng nhập Google thành công. Dùng MutationObserver để
     * tự gắn dropdown ngay khi phần tử này xuất hiện/hiển thị, không cần sửa
     * logic đăng nhập hiện có.
     */
    function watchUserBadge() {
        if (attachToUserBadge()) return;
        const observer = new MutationObserver(() => {
            if (attachToUserBadge()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    }

    /* ============================================================
     * 6. Khởi tạo
     * ============================================================ */
    function init() {
        bindModalClose();
        watchTopbar();     // Lối vào chính: nút cố định trên topbar
        watchUserBadge();  // Lối vào phụ: dropdown tại #userBadge
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
