import { Globe2, ScanLine, TicketCheck, WalletCards } from "lucide-react";
import { ShowForm } from "@/app/tao-show/show-form";

export default function DashboardCreateShowPage() {
  return <main className="mx-auto grid max-w-[1200px] gap-6 py-3 md:py-5">
    <section className="panel overflow-hidden p-6">
      <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
        <div><p className="text-sm font-medium text-zinc-500">SmartQR &middot; ph&aacute;t h&agrave;nh v&eacute;</p><h1 className="mt-2 text-3xl font-semibold tracking-tight md:text-4xl">T&#7841;o show / s&#7921; ki&#7879;n</h1><p className="mt-3 max-w-2xl text-sm leading-6 text-zinc-600">T&#7841;o trang show / sự kiện hoặc chương trình phát vé miễn phí. Chiến dịch voucher được quản lý riêng trong mục Chiến dịch voucher.</p></div>
        <div className="grid gap-3 sm:grid-cols-2 xl:w-[560px] xl:grid-cols-4"><Mini icon={Globe2} label="Trang public" value="/e/slug" /><Mini icon={TicketCheck} label="Mã vé" value="QR riêng" /><Mini icon={WalletCards} label="Phí nền tảng" value="5% vé trả phí" /><Mini icon={ScanLine} label="Xác minh QR" value="Online / LAN" /></div>
      </div>
      <p className="mt-4 text-xs leading-5 text-zinc-500">Tạo sự kiện sẽ gửi hồ sơ ở trạng thái DRAFT để quản trị viên duyệt. Chưa có lưu nháp riêng, thông báo kết quả hay luồng từ chối và gửi lại. Vé miễn phí giới hạn 4 vé mỗi email hoặc số điện thoại và có rate limit theo IP. Với đơn trả phí, chủ sự kiện chịu phí 5% trên tiền vé; phí làm tròn đến đồng bằng Math.round, vé 0đ không bị tính phí. Hoàn vé/hoàn phí chưa được hỗ trợ tự động.</p>
    </section>
    <ShowForm />
  </main>;
}
function Mini({ icon: Icon, label, value }: { icon: typeof Globe2; label: string; value: string }) { return <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3"><Icon size={17} className="text-zinc-500" /><span className="mt-2 block text-[10px] font-medium uppercase text-zinc-500">{label}</span><b className="mt-1 block text-sm leading-5">{value}</b></div>; }
