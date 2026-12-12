/**
 * UniMate — بوت مراجعات كلية الحاسبات والذكاء الاصطناعي.
 *
 * Cloudflare Worker + D1. كل الحالة في الداتا (env.DB)، مفيش أي حالة في الذاكرة —
 * كل ضغطة بتتقرا من قاعدة البيانات مش من نص الرسالة، وكل رد idempotent.
 *
 * التوكن وسر الويب هوك بيتقروا من Worker secrets فقط (BOT_TOKEN / WEBHOOK_SECRET)
 * وممنوع يظهر أي سر في الكود أو في أي ملف في الريبو.
 */

interface Env {
	DB: D1Database;
	BOT_TOKEN: string;
	WEBHOOK_SECRET: string;
	/** رقم قناة UniMate Data (سر — wrangler secret put DATA_CHANNEL_ID) — لو مش موجود الرفع بيتجاهل تمامًا. */
	DATA_CHANNEL_ID?: string;
}

// ---------------------------------------------------------------------------
// Telegram types
// ---------------------------------------------------------------------------

interface TgUser {
	id: number;
	first_name?: string;
	username?: string;
}

interface TgChat {
	id: number;
	type: string;
	title?: string;
	username?: string;
}

interface TgVideo {
	file_id: string;
	file_unique_id: string;
	duration?: number;
}

interface TgDocument {
	file_id: string;
	file_unique_id: string;
}

interface TgMessage {
	message_id: number;
	from?: TgUser;
	chat: TgChat;
	text?: string;
	caption?: string;
	video?: TgVideo;
	document?: TgDocument;
}

interface TgCallbackQuery {
	id: string;
	from: TgUser;
	data?: string;
	message?: TgMessage;
}

interface TgUpdate {
	update_id: number;
	message?: TgMessage;
	callback_query?: TgCallbackQuery;
	channel_post?: TgMessage;
}

/** أنماط أزرار Bot API 9.4 — النسخ القديمة بتتجاهلها وتشوف الزرار عادي. */
type KbStyle = "primary" | "success" | "danger";

interface KbButton {
	text: string;
	callback_data?: string;
	url?: string;
	style?: KbStyle;
}

interface Kb {
	inline_keyboard: KbButton[][];
}

const kb = (rows: KbButton[][]): Kb => ({ inline_keyboard: rows });

/** كيبورد التحت بتاع شاشة مشاهدة الفيديو (ReplyKeyboardMarkup). */
interface KbReply {
	keyboard: { text: string; style?: KbStyle }[][];
	resize_keyboard?: boolean;
}

/** كيبورد الفيديو: أرقام فيديوهات الصفحة + تنقل الصفحات + خلصت/رجوع. */
function buildVideoReplyKb(idxList: number[], page: number): KbReply {
	const total = idxList.length;
	const pageCount = Math.max(1, Math.ceil(total / VIDEOS_PER_PAGE));
	const safePage = Math.min(Math.max(1, page), pageCount);
	const rows: { text: string; style?: KbStyle }[][] = [];
	const numbers = idxList.slice((safePage - 1) * VIDEOS_PER_PAGE, safePage * VIDEOS_PER_PAGE).map((n) => ({ text: String(n) }));
	if (numbers.length > 0) rows.push(numbers);
	if (pageCount > 1) {
		const nav: { text: string; style?: KbStyle }[] = [];
		if (safePage > 1) nav.push({ text: "⏮️ السابق" });
		if (safePage < pageCount) nav.push({ text: "التالي ⏭️" });
		rows.push(nav);
	}
	rows.push([{ text: "⬅️ رجوع" }]);
	return { keyboard: rows, resize_keyboard: true };
}

const REMOVE_KB = { remove_keyboard: true } as const;

/** إيموجي كل مادة في زرارها — نص بس، لأن أزرار تليجرام مفيهاش ألوان أو أشكال. */
const SUBJECT_EMOJI: Record<string, string> = {
	disc: "🧩",
	elec: "⚡",
	comp: "💻",
	math1: "📐",
	math0: "🔢",
	qual: "✅",
	tw: "📝",
	pm: "📊",
	cre: "💡",
};

const subjectButtonLabel = (code: string, title: string): string =>
	SUBJECT_EMOJI[code] ? `${title} ${SUBJECT_EMOJI[code]}` : title;

// ---------------------------------------------------------------------------
// Telegram API helpers
// ---------------------------------------------------------------------------

interface TgResponse<T = unknown> {
	ok: boolean;
	result?: T;
	error_code?: number;
	description?: string;
}

/** بيسجل أي خطأ في جدول errors — فشلها الآمن لو الجدول مش موجود لسه. */
async function logError(
	db: D1Database,
	context: string,
	errorCode: number | null,
	description: string,
	payload?: string
): Promise<void> {
	try {
		await db
			.prepare("INSERT INTO errors (context, error_code, description, payload) VALUES (?, ?, ?, ?)")
			.bind(context, errorCode, description.slice(0, 2000), (payload ?? "").slice(0, 4000) || null)
			.run();
	} catch {
		// الجدول مش موجود لسه — مش هنكسر البوت عشان تسجيل خطأ
	}
}

async function tg<T = unknown>(env: Env, method: string, payload: unknown): Promise<TgResponse<T>> {
	const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
	const out = (await res.json<TgResponse<T>>()) as TgResponse<T>;
	if (!out.ok) {
		await logError(env.DB, method, out.error_code ?? null, out.description ?? "unknown error", JSON.stringify(payload));
	}
	return out;
}

async function tgUpload(env: Env, method: string, form: FormData): Promise<TgResponse> {
	const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
		method: "POST",
		body: form,
	});
	const out = (await res.json<TgResponse>()) as TgResponse;
	if (!out.ok) {
		await logError(env.DB, method, out.error_code ?? null, out.description ?? "unknown error", "(multipart upload)");
	}
	return out;
}

/** بيبعت فيديو أو ملف للطالب — ولو تليجرام رفض بيظهر الوصف في الشات فورًا، مفيش صمت. */
async function tgMediaToUser(
	env: Env,
	method: "sendVideo" | "sendDocument",
	payload: Record<string, unknown>,
	chatId: number
): Promise<TgResponse> {
	// حماية المحتوى: ممنوع التحويل أو الحفظ أو السكرين شوت — كل اللي بيمر هنا محتوى للطالب
	payload.protect_content = true;
	const res = await tg(env, method, payload);
	if (!res.ok) {
		if (res.error_code === 403) {
			// ا��طالب عامل بلوك للبوت — بنسجله في الداتا ومش محتاج رسالة
			await markBlocked(env.DB, chatId);
		} else {
			await tg(env, "sendMessage", {
				chat_id: chatId,
				text: `⚠️ حصلت مشكلة والبوت مقدرش يبعت العنصر ده دلوقتي.\nوصف الخطأ من تليجرام: ${res.description ?? "غير معروف"}`,
			});
		}
	}
	return res;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const MONTHS_AR = [
	"يناير",
	"فبراير",
	"مارس",
	"أبريل",
	"مايو",
	"يونيو",
	"يوليو",
	"أغسطس",
	"سبتمبر",
	"أكتوبر",
	"نوفمبر",
	"ديسمبر",
];

function fmtDate(iso: string | null | undefined): string | null {
	if (!iso) return null;
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
	if (!m) return iso;
	const month = MONTHS_AR[Number(m[2]) - 1];
	return month ? `${Number(m[3])} ${month}` : iso;
}

function csvField(value: unknown): string {
	const s = value === null || value === undefined ? "" : String(value);
	return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(header: string[], rows: unknown[][]): string {
	const lines = [header.map(csvField).join(",")];
	for (const row of rows) lines.push(row.map(csvField).join(","));
	// BOM عشان الإكسل يقرا العربي صح
	return "\uFEFF" + lines.join("\r\n");
}

interface PartRow {
	id: number;
	subject_code: string;
	part_no: number;
	title: string | null;
	status: string;
	release_date: string | null;
	description: string | null;
}

interface VideoRow {
	id: number;
	idx: number;
	title: string | null;
	file_id: string;
}

async function getPart(db: D1Database, code: string, partNo: number): Promise<PartRow | null> {
	return db
		.prepare("SELECT id, subject_code, part_no, title, status, release_date, description FROM parts WHERE subject_code = ? AND part_no = ?")
		.bind(code, partNo)
		.first<PartRow>();
}

async function getSubjectTitle(db: D1Database, code: string): Promise<string | null> {
	const row = await db.prepare("SELECT title FROM subjects WHERE code = ?").bind(code).first<{ title: string }>();
	return row?.title ?? null;
}

/** بيسجل آخر عنصر الطالب فتحه (فيديو أو ملف) عشان زرار "كمّل من حيث وقف��". */
async function markLastOpen(
	db: D1Database,
	studentId: number,
	partId: number,
	type: "vid" | "pdf",
	idx: number,
	msgId?: number | null
): Promise<void> {
	// D1 بيرفض undefined في الـ bind — بنحول أي قيمة ناقصة لـ null/قيمة افتراضية
	await db
		.prepare("UPDATE students SET last_part_id = ?, last_type = ?, last_idx = ?, last_msg_id = ? WHERE id = ?")
		.bind(partId ?? null, type ?? "vid", idx ?? 0, msgId ?? null, studentId)
		.run();
}

// ---------------------------------------------------------------------------
// شاشة مشاهدة الفيديو — كيبورد تحت + فيديو واحد في كل مرة
// ---------------------------------------------------------------------------

/** آخر فيديو الطالب فتحه — المكان + الـ message_id بتاع رسالة الفيديو. */
async function getVideoCtx(db: D1Database, studentId: number) {
	return db
		.prepare(
			`SELECT s.last_idx, s.last_msg_id, s.kb_page, p.id AS part_id, p.subject_code, p.part_no, p.status AS part_status, p.release_date
			 FROM students s
			 JOIN parts p ON p.id = s.last_part_id
			 WHERE s.id = ? AND s.last_type = 'vid'`
		)
		.bind(studentId)
		.first<{
			last_idx: number | null;
			last_msg_id: number | null;
			kb_page: number | null;
			part_id: number;
			subject_code: string;
			part_no: number;
			part_status: string;
			release_date: string | null;
		}>();
}

/** بيبعت فيديو بالكيبورد اللي تحت (أرقام الصفحة) ويرجّع message_id بتاع الرسالة. */
async function sendVideoWithKeyboard(
	env: Env,
	chatId: number,
	partId: number,
	video: VideoRow,
	kbPage: number
): Promise<number | null> {
	const idxRows = await env.DB
		.prepare("SELECT idx FROM videos WHERE part_id = ? AND idx > 0 AND status = 'live' ORDER BY idx")
		.bind(partId)
		.all<{ idx: number }>();
	const idxList = (idxRows.results ?? []).map((r) => r.idx);
	const res = await tgMediaToUser(
		env,
		"sendVideo",
		{
			chat_id: chatId,
			video: video.file_id,
			caption: video.title ?? undefined,
			reply_markup: buildVideoReplyKb(idxList, kbPage),
		},
		chatId
	);
	return (res.result as { message_id?: number } | undefined)?.message_id ?? null;
}

/** بيشيل كيبورد الفيديو — رسالة قصيرة بتحمل remove_keyboard. */
async function removeKeyboardNote(env: Env, chatId: number, text: string): Promise<void> {
	await tg(env, "sendMessage", { chat_id: chatId, text, reply_markup: REMOVE_KB });
}

/** التالي/السابق في كيبورد الأرقام — بيقلب صفحة الأرقام (من غير ما يفتح فيديو). */
async function handleVideoPageNav(env: Env, chatId: number, studentId: number, dir: 1 | -1): Promise<void> {
	const db = env.DB;
	const saved = await getVideoCtx(db, studentId);
	if (!saved) {
		await sendMenu(env, chatId);
		return;
	}
	if (saved.part_status !== "live") {
		await showPartLocked(env, chatId, undefined, saved.subject_code, saved.part_no, saved.release_date);
		return;
	}
	const idxRows = await db
		.prepare("SELECT idx FROM videos WHERE part_id = ? AND idx > 0 AND status = 'live' ORDER BY idx")
		.bind(saved.part_id)
		.all<{ idx: number }>();
	const idxList = (idxRows.results ?? []).map((r) => r.idx);
	const pageCount = Math.max(1, Math.ceil(idxList.length / VIDEOS_PER_PAGE));
	const current = Math.min(Math.max(1, saved.kb_page ?? 1), pageCount);
	const target = current + dir;
	if (target < 1) {
		await tg(env, "sendMessage", { chat_id: chatId, text: "دي أول صفحة 👌" });
		return;
	}
	if (target > pageCount) {
		await tg(env, "sendMessage", { chat_id: chatId, text: "دي آخر صفحة في الجزء 👌" });
		return;
	}
	await db.prepare("UPDATE students SET kb_page = ? WHERE id = ?").bind(target, studentId).run();
	await tg(env, "sendMessage", {
		chat_id: chatId,
		text: `اختار رقم الفيديو 👆 (صفحة ${target} من ${pageCount})`,
		reply_markup: buildVideoReplyKb(idxList, target),
	});
}

/** لما الطالب يدوس رقم من الكيبورد — الفيديو القديم يتمسح والجديد يظهر. */
async function handleVideoNumber(env: Env, chatId: number, studentId: number, num: number): Promise<void> {
	const db = env.DB;
	const saved = await getVideoCtx(db, studentId);
	if (!saved) {
		await sendMenu(env, chatId);
		return;
	}
	if (saved.part_status !== "live") {
		await showPartLocked(env, chatId, undefined, saved.subject_code, saved.part_no, saved.release_date);
		return;
	}
	const video = await db
		.prepare("SELECT id, idx, file_id, title FROM videos WHERE part_id = ? AND idx = ? AND idx > 0 AND status = 'live'")
		.bind(saved.part_id, num)
		.first<VideoRow>();
	if (!video) {
		await tg(env, "sendMessage", { chat_id: chatId, text: `مفيش فيديو رقم ${num} في الجزء ده 👌` });
		return;
	}
	// الفيديو القديم بيتشال عشان ميتكومش — لو عدى 48 ساعة ومش بينمسح بنكمل عادي
	if (saved.last_msg_id !== null) {
		await tg(env, "deleteMessage", { chat_id: chatId, message_id: saved.last_msg_id });
	}
	await logEventOnce(db, studentId, "delivered", saved.part_id, video.id);
	const msgId = await sendVideoWithKeyboard(env, chatId, saved.part_id, video, saved.kb_page ?? 1);
	await markLastOpen(db, studentId, saved.part_id, "vid", video.idx, msgId);
}

/** "✅ خلصت الجزء" من كيبورد الفيديو — نفس تدفق done بالظبط + شيل الكيبورد. */
async function handleVideoDoneText(env: Env, chatId: number, studentId: number): Promise<void> {
	const saved = await getVideoCtx(env.DB, studentId);
	if (!saved) {
		await sendMenu(env, chatId);
		return;
	}
	const part = await getPart(env.DB, saved.subject_code, saved.part_no);
	if (!part || part.status !== "live") {
		await showPartLocked(env, chatId, undefined, saved.subject_code, saved.part_no, part?.release_date ?? null);
		return;
	}
	await logEventOnce(env.DB, studentId, "part_done", part.id);
	await showPartDone(env, chatId, undefined, saved.subject_code, saved.part_no);
	const pdf = await env.DB
		.prepare(
			`SELECT file_id, file_key FROM part_files
			 WHERE part_id = ? AND status = 'live'
			 ORDER BY CASE WHEN file_key = 'pdf' THEN 0 ELSE 1 END, file_key
			 LIMIT 1`
		)
		.bind(part.id)
		.first<{ file_id: string; file_key: string }>();
	if (pdf) {
		// شيل الكيبورد مع رسالة الـ PDF نفسها
		await tgMediaToUser(
			env,
			"sendDocument",
			{
				chat_id: chatId,
				document: pdf.file_id,
				caption: pdf.file_key === "pdf" ? "ورقة أسئلة الجزء 📄" : partFileLabel(pdf.file_key),
				reply_markup: REMOVE_KB,
			},
			chatId
		);
	} else {
		await removeKeyboardNote(env, chatId, "لسه مفيش ورقة أسئلة للجزء ده 👌");
	}
	await env.DB.prepare("UPDATE students SET last_msg_id = NULL WHERE id = ?").bind(studentId).run();
}

/** "⬅️ رجوع" من كيبورد الفيديو — شيل الكيبورد ورجع لقايمة الأجزاء. */
async function handleVideoBackText(env: Env, chatId: number, studentId: number): Promise<void> {
	const saved = await getVideoCtx(env.DB, studentId);
	if (!saved) {
		await sendMenu(env, chatId);
		return;
	}
	await removeKeyboardNote(env, chatId, "رجعناك لقايمة الأجزاء 👌");
	await env.DB.prepare("UPDATE students SET last_msg_id = NULL WHERE id = ?").bind(studentId).run();
	await showParts(env, chatId, undefined, saved.subject_code, "part");
}

/** اسم الملف اللي بيظهر للطالب حسب مفتاحه. */
const partFileLabel = (key: string): string =>
	key === "pdf" ? "📄 محتوى الجزء" : key === "rev" ? "📝 ملف المراجعة" : `📎 ${key}`;

/** كل ملفات الجزء اللايفة — الـ pdf الأساسي الأول وبعدين الباقي أبجدي. */
async function getPartFilesLive(db: D1Database, partId: number) {
	const rows = await db
		.prepare(
			`SELECT id, file_key, file_id FROM part_files
			 WHERE part_id = ? AND status = 'live'
			 ORDER BY CASE WHEN file_key = 'pdf' THEN 0 ELSE 1 END, file_key`
		)
		.bind(partId)
		.all<{ id: number; file_key: string; file_id: string }>();
	return rows.results ?? [];
}

/** بيبعت أول ملف لايف في الجزء — بيتستخدم في "كمّل من حيث وقفت" ولما الجزء يكون فيه ملف واحد. */
async function sendPartPdfFile(env: Env, chatId: number, part: PartRow, partNo: number, tgId: number): Promise<void> {
	const files = await getPartFilesLive(env.DB, part.id);
	if (files.length === 0) {
		await tg(env, "sendMessage", { chat_id: chatId, text: "الملف ده لسه مش نزل، جرّب تاني بعد شوية 👌" });
		return;
	}
	const f = files[0];
	const title = await getSubjectTitle(env.DB, part.subject_code);
	await tgMediaToUser(
		env,
		"sendDocument",
		{
			chat_id: chatId,
			document: f.file_id,
			caption: `${partFileLabel(f.file_key)} — الجزء ${partNo}${title ? ` من ${title}` : ""}`,
		},
		tgId
	);
}

// ---------------------------------------------------------------------------
// Students + events (كلهم في D1)
// ---------------------------------------------------------------------------

/** يعمل/يحدّث صف الطالب ويرجّع الـ id الداخلي بتاعه. */
async function ensureStudent(db: D1Database, from: TgUser): Promise<number> {
	const row = await db
		.prepare(
			`INSERT INTO students (tg_id, name, last_seen) VALUES (?, ?, datetime('now'))
			 ON CONFLICT(tg_id) DO UPDATE SET
			   name = excluded.name,
			   last_seen = datetime('now'),
			   deleted_at = NULL
			 RETURNING id`
		)
		.bind(from.id, from.first_name ?? null)
		.first<{ id: number }>();
	return row?.id ?? 0;
}

// ---------------------------------------------------------------------------
// الاشتراك الإجباري في قناة البوت — تحقق مرة واحدة لكل طالب، والأدمنز بيتخطاه
// ---------------------------------------------------------------------------

/** قناة البوت — الاشتراك فيها إجباري على استخدام البوت (القناة نفسها public). */
const CHANNEL_ID = "@UniMate_Channel";
const CHANNEL_URL = "https://t.me/UniMate_Channel";

/** الحالات اللي بتعتبر مشترك عند تليجرام (restricted مع is_member = true كمان). */
function isSubscribed(res: TgResponse): boolean {
	const r = (res.result as { status?: string; is_member?: boolean } | undefined) ?? {};
	if (r.status === "member" || r.status === "administrator" || r.status === "creator") return true;
	// restricted مع is_member = true — مشترك فعلاً عند تليجرام
	return r.status === "restricted" && r.is_member === true;
}

/** بوابة الاشتراك: بترجع true لو الطالب كمل (مشترك / أدمن / فشل التحقق فشل مفتوح). */
async function requireChannel(env: Env, chatId: number, tgId: number, studentId: number): Promise<boolean> {
	const db = env.DB;
	// الأدمنز (الأونر والأدمن) بيتخطوا التحقق خالص
	if (await getAdminRole(db, tgId)) return true;
	// اللي اتحقق قبل كده بيعدي على طول — منغير أي تحقق تاني
	const st = await db
		.prepare("SELECT channel_ok FROM students WHERE id = ?")
		.bind(studentId)
		.first<{ channel_ok: number }>();
	if ((st?.channel_ok ?? 0) === 1) return true;
	const res = await tg(env, "getChatMember", { chat_id: CHANNEL_ID, user_id: tgId });
	if (!res.ok) {
		// لو حصلت مشكلة في القناة — البوت ميقفلش على الكل: بنعدّي الطالب ونسجل الخطأ بس
		await logError(env.DB, "getChatMember", tgId, res.description ?? "unknown");
		return true;
	}
	if (isSubscribed(res)) {
		// اتأكد مرة واحدة — من هنا للقدام عادي عادي
		await db.prepare("UPDATE students SET channel_ok = 1 WHERE id = ?").bind(studentId).run();
		return true;
	}
	await showSubscribeScreen(env, chatId);
	return false;
}

/** شاشة الاشتراك — قصيرة وودودة، وتفضل معاه لحد ما يتمسك. */
async function showSubscribeScreen(env: Env, chatId: number): Promise<void> {
	await tg(env, "sendMessage", {
		chat_id: chatId,
		text: "أهلاً بيك في UniMate 👋\nقبل ما تبدأ، اشترك في قناة البوت عشان توصلك تحديثات المراجعات، وبعدين دوس \"تم الاشتراك\" 👇",
		reply_markup: kb([
			[{ text: "📢 اشترك في القناة", url: CHANNEL_URL }],
			[{ text: "✅ تم الاشتراك", callback_data: "subok", style: "success" }],
		]),
	});
}

async function touch(db: D1Database, tgId: number, subject?: string, part?: number): Promise<void> {
	const sets = ["last_seen = datetime('now')"];
	const args: (string | number)[] = [];
	if (subject !== undefined) {
		sets.push("current_subject = ?");
		args.push(subject);
	}
	if (part !== undefined) {
		sets.push("current_part = ?");
		args.push(part);
	}
	args.push(tgId);
	await db
		.prepare(`UPDATE students SET ${sets.join(", ")} WHERE tg_id = ?`)
		.bind(...args)
		.run();
}

/** بيسجل حركة مرة واحدة بس — تكرار نفس الضغطة مش بيزوّد صفوف. */
async function logEventOnce(
	db: D1Database,
	studentId: number,
	event: string,
	partId?: number | null,
	videoId?: number | null
): Promise<void> {
	if (event !== "open") {
		let dup: unknown;
		if ((event === "delivered" || event === "file_open") && videoId) {
			dup = await db
				.prepare("SELECT id FROM watch_events WHERE student_id = ? AND event = 'delivered' AND video_id = ?")
				.bind(studentId, videoId)
				.first();
		} else if (partId) {
			dup = await db
				.prepare("SELECT id FROM watch_events WHERE student_id = ? AND event = ? AND part_id = ?")
				.bind(studentId, event, partId)
				.first();
		}
		if (dup) return;
	}
	await db
		.prepare("INSERT INTO watch_events (student_id, video_id, part_id, event) VALUES (?, ?, ?, ?)")
		.bind(studentId, videoId ?? null, partId ?? null, event)
		.run();
}

async function markBlocked(db: D1Database, tgId: number): Promise<void> {
	await db
		.prepare("UPDATE students SET blocked_at = datetime('now') WHERE tg_id = ? AND blocked_at IS NULL")
		.bind(tgId)
		.run();
}

// ---------------------------------------------------------------------------
// Admin helpers
// ---------------------------------------------------------------------------

async function getAdminRole(db: D1Database, tgId: number): Promise<"owner" | "admin" | null> {
	const row = await db.prepare("SELECT role FROM admins WHERE tg_id = ?").bind(tgId).first<{ role: string }>();
	if (!row) return null;
	return row.role === "owner" ? "owner" : "admin";
}

const isAdminRole = (role: "owner" | "admin" | null): boolean => role === "owner" || role === "admin";

// ---------------------------------------------------------------------------
// Screen rendering
// ---------------------------------------------------------------------------

/** بيعدّل الرسالة الحالية لو ينفع، وإلا بيبعت رسالة جديدة. */
async function show(
	env: Env,
	chatId: number,
	messageId: number | undefined,
	text: string,
	keyboard?: Kb
): Promise<void> {
	if (messageId) {
		const edited = await tg(env, "editMessageText", {
			chat_id: chatId,
			message_id: messageId,
			text,
			reply_markup: keyboard,
		});
		if (edited.ok) return;
	}
	await tg(env, "sendMessage", { chat_id: chatId, text, reply_markup: keyboard });
}

/** الشاشة الرئيسية: رسالة ترحيب + زرار "كمّل من حيث وقفت" لو فيه وقفة محفوظة + قايمة المواد. */
async function sendMenu(env: Env, chatId: number, tgId?: number, skipGreeting = false): Promise<void> {
	const subs = await env.DB.prepare("SELECT code, title FROM subjects WHERE active = 1 ORDER BY order_index, code").all<{
		code: string;
		title: string;
	}>();
	const rows: KbButton[][] = [];
	if (tgId !== undefined) {
		const saved = await env.DB
			.prepare("SELECT last_type FROM students WHERE tg_id = ? AND last_type IS NOT NULL")
			.bind(tgId)
			.first<{ last_type: string }>();
		if (saved) {
			rows.push([{ text: "▶️ كمّل من حيث وقفت", callback_data: "resume", style: "success" }]);
		}
	}
	for (let i = 0; i < (subs.results ?? []).length; i += 2) {
		rows.push((subs.results ?? []).slice(i, i + 2).map((s) => ({ text: subjectButtonLabel(s.code, s.title), callback_data: `subj:${s.code}`, style: "primary" as KbStyle })));
	}
	rows.push([{ text: "👨‍💻 للدعم والمطورين", callback_data: "devs" }]);
	const hasSubjects = (subs.results ?? []).length > 0;
	const text =
		(skipGreeting ? "" : "أهلاً بيك 👋\n") +
		(hasSubjects
			? "مراجعات كل مواد حاسبات وذكاء اصطناعي جاهزة هنا — اختار مادتك وابدأ:"
			: "لسه بنجهز المواد، ارجع قريب 🙂");
	await tg(env, "sendMessage", { chat_id: chatId, text, reply_markup: rows.length > 0 ? kb(rows) : undefined });
}

/** قايمة المواد جوه رسالة موجودة (للرجوع بالتعديل). */
async function showSubjectsMenu(env: Env, chatId: number, messageId: number | undefined): Promise<void> {
	const subs = await env.DB.prepare("SELECT code, title FROM subjects WHERE active = 1 ORDER BY order_index, code").all<{
		code: string;
		title: string;
	}>();
	const subjectButtons: KbButton[] = (subs.results ?? []).map((s) => ({
		text: subjectButtonLabel(s.code, s.title),
		callback_data: `subj:${s.code}`,
		style: "primary" as KbStyle,
	}));
	const rows: KbButton[][] = [];
	for (let i = 0; i < subjectButtons.length; i += 2) {
		rows.push(subjectButtons.slice(i, i + 2));
	}
	rows.push([{ text: "👨‍💻 للدعم والمطورين", callback_data: "devs" }]);
	const text = rows.length > 1 ? "اختار مادتك:" : "لسه مفيش مواد متاحة، ارجع قريب 🙂";
	await show(env, chatId, messageId, text, rows.length > 1 ? kb(rows) : undefined);
}

/** قايمة الأجزاء — بـ prefix مختلف حسب النوع (part للفيديوهات، pdf للملفات). */
async function showParts(
	env: Env,
	chatId: number,
	messageId: number | undefined,
	code: string,
	cbPrefix: "part" | "pdf"
): Promise<void> {
	const sub = await env.DB.prepare("SELECT title FROM subjects WHERE code = ?").bind(code).first<{ title: string }>();
	if (!sub) {
		await show(env, chatId, messageId, "مفيش مادة بالكود ده.", undefined);
		return;
	}
	const parts = await env.DB.prepare(
		"SELECT id, part_no, title, status, release_date, description FROM parts WHERE subject_code = ? ORDER BY part_no"
	)
		.bind(code)
		.all<PartRow>();
	const lines: string[] = [];
	for (const p of parts.results ?? []) {
		const d = fmtDate(p.release_date);
		const status = p.status === "live" ? "متاح ✅" : d ? `هينزل ${d} 🗓` : "قريبًا ⏳";
		const label = p.title && p.title !== `جزء ${p.part_no}` ? `جزء ${p.part_no} — ${p.title}` : `جزء ${p.part_no}`;
		lines.push(`• ${label}: ${status}`);
		if (p.description) lines.push(`   ${p.description}`);
	}
	const rows: KbButton[][] = (parts.results ?? []).map((p) => [
		{ text: `جزء ${p.part_no}`, callback_data: `${cbPrefix}:${code}:${p.part_no}` },
	]);
	if (cbPrefix === "pdf") {
		// 🌙 ليلة الامتحان — ملف المادة كلها، بيظهر بس لو مرفوع ومنشور
		const allRev = await env.DB
			.prepare("SELECT file_id FROM subject_files WHERE subject_code = ? AND file_key = 'review' AND status = 'live'")
			.bind(code)
			.first<{ file_id: string }>();
		if (allRev) {
			rows.push([{ text: "🌙 ليلة الامتحان", callback_data: `sfile:${code}` }]);
		}
	}
	rows.push([{ text: "⬅️ رجوع", callback_data: `subj:${code}` }]);
	const text = `${sub.title}\n\n${lines.length > 0 ? lines.join("\n") : "لسه مفيش أجزاء هنا."}`;
	await show(env, chatId, messageId, text, rows.length > 0 ? kb(rows) : undefined);
}

/** شاشة المادة — اختيار نوع المحتوى (فيديوها�� أو ملفات). */
async function showSubjectType(env: Env, chatId: number, messageId: number | undefined, code: string): Promise<void> {
	const sub = await env.DB.prepare("SELECT title FROM subjects WHERE code = ?").bind(code).first<{ title: string }>();
	if (!sub) {
		await show(env, chatId, messageId, "مفيش مادة بالكود ده.", undefined);
		return;
	}
	await show(
		env,
		chatId,
		messageId,
		`${sub.title}\n\nعايز تبدأ بإيه؟`,
		kb([
			[{ text: "📹 فيديوهات المراجعة النهائية", callback_data: `type:${code}:vid`, style: "primary" }],
			[{ text: "📁 ملفات المراجعة", callback_data: `type:${code}:pdf`, style: "primary" }],
			[{ text: "⬅️ رجوع", callback_data: "menu" }],
		])
	);
}

/** S2b: جزء لسه مانزلش. */
async function showPartLocked(
	env: Env,
	chatId: number,
	messageId: number | undefined,
	code: string,
	partNo: number,
	releaseDate: string | null
): Promise<void> {
	const title = await getSubjectTitle(env.DB, code);
	const subject = title ? ` من ${title}` : "";
	const pt = await env.DB
		.prepare("SELECT title FROM parts WHERE subject_code = ? AND part_no = ?")
		.bind(code, partNo)
		.first<{ title: string | null }>();
	const label = pt?.title && pt.title !== `الجزء ${partNo}` ? `الجزء ${partNo} — ${pt.title}` : `الجزء ${partNo}`;
	const d = fmtDate(releaseDate);
	const text = d
		? `${label}${subject} هينزل يوم ${d} 🗓`
		: `${label}${subject} قريبًا ⏳`;
	await show(
		env,
		chatId,
		messageId,
		text,
		kb([
			[{ text: "🔔 بلّغني لما ينزل", callback_data: `notify:${code}:${partNo}`, style: "success" }],
			[{ text: "رجوع", callback_data: `back:${code}` }],
		])
	);
}

/** S3: شاشة الجزء — قايمة الفيديوهات بالترتيب، 5 فيديو في كل صفحة. */
const VIDEOS_PER_PAGE = 5;

async function showPart(
	env: Env,
	chatId: number,
	messageId: number | undefined,
	code: string,
	partNo: number,
	page = 1
) {
	const part = await getPart(env.DB, code, partNo);
	if (!part) {
		await show(env, chatId, messageId, "مفيش جزء بالمواصفات دي.", undefined);
		return;
	}
	// القاعدة: حالة الجزء بتتقرا من الداتا قبل أي فيديو — مش من نص الرسالة.
	if (part.status !== "live") {
		await showPartLocked(env, chatId, messageId, code, partNo, part.release_date);
		return part;
	}
	const vids = await env.DB.prepare(
		"SELECT id, idx, title FROM videos WHERE part_id = ? AND idx > 0 AND status = 'live' ORDER BY idx"
	)
		.bind(part.id)
		.all<VideoRow>();
	const all = vids.results ?? [];
	const pageCount = Math.max(1, Math.ceil(all.length / VIDEOS_PER_PAGE));
	const safePage = Math.min(Math.max(1, page), pageCount);
	const rows: KbButton[][] = all
		.slice((safePage - 1) * VIDEOS_PER_PAGE, safePage * VIDEOS_PER_PAGE)
		.map((v) => [
			{
				text: v.title ? `🎬 ${v.title}` : `فيديو ${v.idx}`,
				callback_data: `vid:${code}:${partNo}:${v.idx}`,
			},
		]);
	if (pageCount > 1) {
		const nav: KbButton[] = [];
		if (safePage > 1) nav.push({ text: "السابق ⏮️", callback_data: `page:${code}:${partNo}:${safePage - 1}` });
		if (safePage < pageCount) nav.push({ text: "التالي ⏭️", callback_data: `page:${code}:${partNo}:${safePage + 1}` });
		rows.push(nav);
	}
	rows.push([{ text: "⬅️ رجوع", callback_data: `back:${code}` }]);
	const title = await getSubjectTitle(env.DB, code);
	const partLabel = part.title && part.title !== `الجزء ${partNo}` ? `الجزء ${partNo} — ${part.title}` : `الجزء ${partNo}`;
	const pages = pageCount > 1 ? `\n(صفحة ${safePage} من ${pageCount})` : "";
	const empty = all.length === 0 ? "\nلسه مفيش فيديوهات منشورة هنا." : "";
	await show(
		env,
		chatId,
		messageId,
		`${partLabel}${title ? ` من ${title}` : ""}${pages}${empty}\nاختار الفيديو وابدأ 👇`,
		kb(rows)
	);
	return part;
}

/** S4: آخر الجزء — ورقة الأسئلة + سؤال "فهمت؟". */
async function showPartDone(
	env: Env,
	chatId: number,
	messageId: number | undefined,
	code: string,
	partNo: number
): Promise<void> {
	const next = await env.DB.prepare("SELECT status FROM parts WHERE subject_code = ? AND part_no = ?")
		.bind(code, partNo + 1)
		.first<{ status: string }>();
	const rows: KbButton[][] = [
		[
			{ text: "✅ فهمت", callback_data: `und:${code}:${partNo}:ok`, style: "success" },
			{ text: "❌ مش فاهم", callback_data: `und:${code}:${partNo}:unclear` },
			{ text: "💡 محتاج مثال", callback_data: `und:${code}:${partNo}:example` },
		],
	];
	if (next) {
		rows.push([{ text: `الجزء ${partNo + 1} ▶️`, callback_data: `next:${code}:${partNo}`, style: "primary" }]);
	}
	const title = await getSubjectTitle(env.DB, code);
	await show(env, chatId, messageId, `برافو 👏 خلصت الجزء ${partNo}${title ? ` من ${title}` : ""}!\nورقة الأسئلة جايالك في الرسالة اللي بعدها.\n\nفهمت ولا لسه؟`, kb(rows));
}

// ---------------------------------------------------------------------------
// Callback handlers
// ---------------------------------------------------------------------------

async function handleCallback(env: Env, cb: TgCallbackQuery, ctx: ExecutionContext): Promise<void> {
	const data = cb.data ?? "";
	const chatId = cb.message?.chat.id;
	const messageId = cb.message?.message_id;
	// رد سريع على تليجرام عشان الزرار ميفضلش دوّار
	try {
		await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
	} catch (err) {
		// الرد على الزرار مهم في كل الحالات عشان ميفضلش معلق — ولو فشل بنسجله
		await logError(env.DB, "answerCallbackQuery", null, String(err));
	}
	if (!chatId || !data) return;

	const db = env.DB;
	const seg = data.split(":");
	const studentId = await ensureStudent(db, cb.from);

	// بوابة الاشتراك الإجباري — زرار التحقق نفسه ("subok") مستثنى منه
	if (seg[0] !== "subok" && seg[0] !== "del" && !(await requireChannel(env, chatId, cb.from.id, studentId))) return;

	switch (seg[0]) {
		case "menu": {
			// الرجوع لقايمة المواد من أي شاشة
			await showSubjectsMenu(env, chatId, messageId);
			break;
		}

		case "subok": {
			// "✅ تم الاشتراك" — التحقق الحقيقي من تليجرام نفسه
			const res = await tg(env, "getChatMember", { chat_id: CHANNEL_ID, user_id: cb.from.id });
			if (!res.ok) {
				// فشل التحقق فشل مفتوح — منبنقفلش حد بسببه، بس بنسجل
				await logError(env.DB, "getChatMember", cb.from.id, res.description ?? "unknown");
				await tg(env, "sendMessage", { chat_id: chatId, text: "حصلت مشكلة في التحقق دلوقتي، جرّب تاني بعد شوية 👌" });
				break;
			}
			if (isSubscribed(res)) {
				// مشترك فعلًا — بندوّل العلامة ونكمله للقايمة
				await db.prepare("UPDATE students SET channel_ok = 1 WHERE id = ?").bind(studentId).run();
				await tg(env, "sendMessage", { chat_id: chatId, text: "تمام! أهلاً بيك في UniMate 👋" });
				await sendMenu(env, chatId);
			} else {
				await tg(env, "sendMessage", { chat_id: chatId, text: "لسه مشتركتش 👌 اشترك في القناة الأول وبعدين دوس تم الاشتراك." });
				await showSubscribeScreen(env, chatId);
			}
			break;
		}

		case "devs": {
			// شاشة المطورين — لينكات تليجرام مباشرة
			await show(
				env,
				chatId,
				messageId,
				"👨‍💻 للدعم والمطورين\n\nلو محتاج أي حاجة، كلم المطورين على تليجرام:",
				kb([
					[
						{ text: "محمود ناصف", url: "https://t.me/mahmoud_nasef_dev", style: "primary" },
						{ text: "محمد علاء", url: "https://t.me/M7_7731", style: "success" },
					],
					[{ text: "⬅️ رجوع", callback_data: "menu" }],
				])
			);
			break;
		}

		case "resume": {
			// "كمّل من حيث وقفت": بنرجّع الطالب لآخر فيديو أو ملف فتحه
			const saved = await db
				.prepare(
					`SELECT s.last_type, p.subject_code, p.part_no, p.status AS part_status, p.release_date
					 FROM students s
					 JOIN parts p ON p.id = s.last_part_id
					 WHERE s.id = ? AND s.last_type IS NOT NULL`
				)
				.bind(studentId)
				.first<{
					last_type: string;
					subject_code: string;
					part_no: number;
					part_status: string;
					release_date: string | null;
				}>();
			if (!saved || (saved.last_type !== "vid" && saved.last_type !== "pdf")) {
				await showSubjectsMenu(env, chatId, messageId);
				break;
			}
			await touch(db, cb.from.id, saved.subject_code, saved.part_no);
			if (saved.part_status !== "live") {
				// حالة الجزء اتغيرت من وقت ما وقف — بنعرضه كأنه لسه
				await showPartLocked(env, chatId, messageId, saved.subject_code, saved.part_no, saved.release_date);
				break;
			}
			if (saved.last_type === "pdf") {
				const part = await getPart(db, saved.subject_code, saved.part_no);
				if (part) await sendPartPdfFile(env, chatId, part, saved.part_no, cb.from.id);
				break;
			}
			// فيديو: بنوديه على شاشة الجزء اللي فيه آخر فيديو فتحه
			await showPart(env, chatId, messageId, saved.subject_code, saved.part_no);
			break;
		}

		case "subj": {
			const code = seg[1] ?? "";
			await touch(db, cb.from.id, code);
			await showSubjectType(env, chatId, messageId, code);
			break;
		}

		case "type": {
			// اختيار نوع المحتوى: فيديوهات المراجعة أو ملفات المراجعة
			const code = seg[1] ?? "";
			const kind = seg[2] ?? "";
			if (kind !== "vid" && kind !== "pdf") break;
			await touch(db, cb.from.id, code);
			await showParts(env, chatId, messageId, code, kind === "vid" ? "part" : "pdf");
			break;
		}

		case "pdf": {
			// ملفات الجزء — ملف واحد يتبعت على طول، وأكتر من ملف قايمة واحدة
			const code = seg[1] ?? "";
			const partNo = Number(seg[2]);
			if (!code || !Number.isInteger(partNo)) break;
			const part = await getPart(db, code, partNo);
			if (!part) break;
			if (part.status !== "live") {
				await showPartLocked(env, chatId, messageId, code, partNo, part.release_date);
				break;
			}
			const files = await getPartFilesLive(db, part.id);
			if (files.length === 0) {
				await show(env, chatId, messageId, "لسه مفيش ملفات للجزء ده، جرّب تاني بعد شوية 👌", undefined);
				break;
			}
			if (files.length === 1) {
				await markLastOpen(db, studentId, part.id, "pdf", 0, null);
				await logEventOnce(db, studentId, "file_open", part.id, files[0].id);
				await sendPartPdfFile(env, chatId, part, partNo, cb.from.id);
				break;
			}
			const rows: KbButton[][] = files.map((f) => [
				{ text: partFileLabel(f.file_key), callback_data: `pfile:${code}:${partNo}:${f.file_key}` },
			]);
			rows.push([{ text: "⬅️ رجوع", callback_data: `subj:${code}` }]);
			await show(env, chatId, messageId, `ملفات الجزء ${partNo} — اختار الملف:`, kb(rows));
			break;
		}

		case "pfile": {
			// فتح ملف معين من قايمة ملفات الجزء
			const code = seg[1] ?? "";
			const partNo = Number(seg[2]);
			const key = (seg[3] ?? "").toLowerCase();
			if (!code || !Number.isInteger(partNo) || !/^[a-z]{1,20}$/.test(key)) break;
			const part = await getPart(db, code, partNo);
			if (!part || part.status !== "live") {
				await showPartLocked(env, chatId, messageId, code, partNo, part?.release_date ?? null);
				break;
			}
			const file = await db
				.prepare("SELECT id, file_id FROM part_files WHERE part_id = ? AND file_key = ? AND status = 'live'")
				.bind(part.id, key)
				.first<{ id: number; file_id: string }>();
			if (!file) {
				await show(env, chatId, messageId, "الملف ده لسه مش موجود، جرّب تاني بعد شوية 👌", undefined);
				break;
			}
			await logEventOnce(db, studentId, "file_open", part.id, file.id);
			await markLastOpen(db, studentId, part.id, "pdf", 0, null);
			const title = await getSubjectTitle(db, code);
			await tgMediaToUser(
				env,
				"sendDocument",
				{
					chat_id: chatId,
					document: file.file_id,
					caption: `${partFileLabel(key)} — الجزء ${partNo}${title ? ` من ${title}` : ""}`,
				},
				cb.from.id
			);
			break;
		}

		case "sfile": {
			// 🌙 ليلة الامتحان — ملف المادة كلها، بيتبعت على طول
			const code = seg[1] ?? "";
			if (!code) break;
			const sf = await db
				.prepare("SELECT file_id FROM subject_files WHERE subject_code = ? AND file_key = 'review' AND status = 'live'")
				.bind(code)
				.first<{ file_id: string }>();
			if (!sf) {
				await show(env, chatId, messageId, "الملف ده لسه مش نزل، جرّب تاني بعد شوية 👌", undefined);
				break;
			}
			const title = await getSubjectTitle(db, code);
			await tgMediaToUser(
				env,
				"sendDocument",
				{
					chat_id: chatId,
					document: sf.file_id,
					caption: `🌙 ليلة الامتحان${title ? ` — ${title}` : ""}`,
				},
				cb.from.id
			);
			break;
		}

		case "part": {
			const code = seg[1] ?? "";
			const partNo = Number(seg[2]);
			if (!code || !Number.isInteger(partNo)) break;
			await touch(db, cb.from.id, code, partNo);
			await showPart(env, chatId, messageId, code, partNo);
			break;
		}

		case "page": {
			// التنقل بين صفحات فيديوهات الجزء — الحالة في الـ callback نفسه، مفيش ذاكرة
			const code = seg[1] ?? "";
			const partNo = Number(seg[2]);
			const page = Number(seg[3]);
			if (!code || !Number.isInteger(partNo) || !Number.isInteger(page)) break;
			await showPart(env, chatId, messageId, code, partNo, page);
			break;
		}

		case "back": {
			const code = seg[1] ?? "";
			await showParts(env, chatId, messageId, code, "part");
			break;
		}

		case "notify": {
			const code = seg[1] ?? "";
			const partNo = Number(seg[2]);
			if (!code || !Number.isInteger(partNo)) break;
			const part = await getPart(db, code, partNo);
			if (!part) break;
			// لو الجزء نزل في نفس اللحظة، نعرضه بدل التنبيه
			if (part.status === "live") {
				await showPart(env, chatId, messageId, code, partNo);
				break;
			}
			await logEventOnce(db, studentId, "notify", part.id);
			await show(
				env,
				chatId,
				messageId,
				"تمام 🔔 أول ما ينزل هبعتلك على طول هنا.",
				kb([[{ text: "رجوع", callback_data: `back:${code}` }]])
			);
			break;
		}

		case "vid": {
			const code = seg[1] ?? "";
			const partNo = Number(seg[2]);
			const idx = Number(seg[3]);
			if (!code || !Number.isInteger(partNo) || !Number.isInteger(idx)) break;
			const part = await getPart(db, code, partNo);
			// الحالة من الداتا دايماً — الزرار القديم مبيتجاوزش القاعدة
			if (!part || part.status !== "live") {
				await showPartLocked(env, chatId, messageId, code, partNo, part?.release_date ?? null);
				break;
			}
			const video = await db
				.prepare("SELECT id, idx, file_id, title FROM videos WHERE part_id = ? AND idx = ? AND status = 'live'")
				.bind(part.id, idx)
				.first<VideoRow>();
			if (!video) {
				await show(env, chatId, messageId, "الفيديو ده لسه مش موجود، جرّب تاني بعد شوية 👌", undefined);
				break;
			}
			await logEventOnce(db, studentId, "delivered", part.id, video.id);
			const idxRows = await db
				.prepare("SELECT idx FROM videos WHERE part_id = ? AND idx > 0 AND status = 'live' ORDER BY idx")
				.bind(part.id)
				.all<{ idx: number }>();
			const idxList = (idxRows.results ?? []).map((r) => r.idx);
			const pos = idxList.indexOf(video.idx);
			const kbPage = pos >= 0 ? Math.floor(pos / VIDEOS_PER_PAGE) + 1 : 1;
			const sentMsgId = await sendVideoWithKeyboard(env, chatId, part.id, video, kbPage);
			await markLastOpen(db, studentId, part.id, "vid", video.idx, sentMsgId);
			await db.prepare("UPDATE students SET kb_page = ? WHERE id = ?").bind(kbPage, studentId).run();
			break;
		}

		case "done": {
			const code = seg[1] ?? "";
			const partNo = Number(seg[2]);
			if (!code || !Number.isInteger(partNo)) break;
			const part = await getPart(db, code, partNo);
			if (!part || part.status !== "live") {
				await showPartLocked(env, chatId, messageId, code, partNo, part?.release_date ?? null);
				break;
			}
			await logEventOnce(db, studentId, "part_done", part.id);
			await showPartDone(env, chatId, messageId, code, partNo);
			// ورقة الأسئلة (PDF) بتتبعت في آخر الجزء
			const pdf = await db
				.prepare(
					`SELECT file_id, file_key FROM part_files
					 WHERE part_id = ? AND status = 'live'
					 ORDER BY CASE WHEN file_key = 'pdf' THEN 0 ELSE 1 END, file_key
					 LIMIT 1`
				)
				.bind(part.id)
				.first<{ file_id: string; file_key: string }>();
			if (pdf) {
				await tgMediaToUser(
					env,
					"sendDocument",
					{
						chat_id: chatId,
						document: pdf.file_id,
						caption: pdf.file_key === "pdf" ? "ورقة أسئلة الجزء 📄" : partFileLabel(pdf.file_key),
					},
					chatId
				);
			}
			break;
		}

		case "und":
		case "next": {
			const code = seg[1] ?? "";
			const partNo = Number(seg[2]);
			if (!code || !Number.isInteger(partNo)) break;
			const part = await getPart(db, code, partNo);
			if (!part) break;
			if (seg[0] === "und") {
				const answer = seg[3] ?? "";
				if (!["ok", "unclear", "example"].includes(answer)) break;
				// UNIQUE(student_id, part_id) بيمنع التكرار — إعادة الضغطة بتحدّث مش بتزوّد
				await db
					.prepare(
						`INSERT INTO feedback (student_id, part_id, answer) VALUES (?, ?, ?)
						 ON CONFLICT(student_id, part_id) DO UPDATE SET answer = excluded.answer, ts = datetime('now')`
					)
					.bind(studentId, part.id, answer)
					.run();
			}
			// الشاشة اللي بعدها: شاشة الجزء اللي بعده
			const nextNo = partNo + 1;
			const nextPart = await getPart(db, code, nextNo);
			if (nextPart) {
				await touch(db, cb.from.id, code, nextNo);
				if (nextPart.status === "live") {
					await showPart(env, chatId, messageId, code, nextNo);
				} else {
					await showPartLocked(env, chatId, messageId, code, nextNo, nextPart.release_date);
				}
			} else {
				await show(env, chatId, messageId, "خلصت كل حاجة متاحة لحد دلوقتي 🎉 أول ما ينزل جديد هتلاقيه هنا 👀", undefined);
				await sendMenu(env, chatId);
			}
			break;
		}

		case "adm": {
			// أوامر الأدمن من غير ما نكشف إنها موجودة
			const role = await getAdminRole(db, cb.from.id);
			if (!isAdminRole(role)) break;
			if (seg[1] === "stats") {
				await sendStats(env, chatId);
			} else if (seg[1] === "export") {
				await exportStudentsCsv(env, chatId);
			}
			break;
		}

		case "ap": {
			// لوحة الأدمن — البوابة بتعيد التحقق من الصلاحية عند كل ضغطة (callback_data مش بيتصدق)
			const role = await adminGate(db, cb.from.id, cb.message?.chat.type);
			if (!role) {
				await show(env, chatId, messageId, "اللوحة دي للأدمن بس 🙂", undefined);
				break;
			}
			const owner = role === "owner";
			const a = seg[1] ?? "";

			if (a === "menu") {
				await showAdminMenu(env, chatId, messageId, owner);
				break;
			}
			if (a === "stats") {
				await showAdminStats(env, chatId, messageId);
				break;
			}
			if (a === "m") {
				const page = Number(seg[2]);
				await showAdminMembers(env, chatId, messageId, Number.isInteger(page) && page > 0 ? page : 1);
				break;
			}
			if (a === "u") {
				const tgId = Number(seg[2]);
				if (!Number.isInteger(tgId)) break;
				await showAdminStudent(env, chatId, messageId, tgId);
				break;
			}
			if (a === "ud") {
				const tgId = Number(seg[2]);
				if (!Number.isInteger(tgId)) break;
				await show(
					env,
					chatId,
					messageId,
					`هتمسح كل بيانات الطالب ${tgId}: حركاته وإجاباته وصفه كله.\nمتأكد؟`,
					kb([
						[{ text: "🗑️ أيوه، امسح", callback_data: `ap:ud2:${tgId}`, style: "danger" }],
						[{ text: "لأ، رجعت بالي", callback_data: `ap:u:${tgId}` }],
					])
				);
				break;
			}
			if (a === "ud2") {
				const tgId = Number(seg[2]);
				if (!Number.isInteger(tgId)) break;
				await purgeStudent(db, tgId);
				await show(env, chatId, messageId, "اتمسحت بيانات الطالب ✅", kb([[{ text: "⬅️ رجوع للأعضاء", callback_data: "ap:m:1" }]]));
				break;
			}

			// 📤 نشر جزء
			if (a === "pub") {
				const code = (seg[2] ?? "").toLowerCase();
				if (code) {
					// ap:pub:<code> — قايمة أجزاء المادة (+ ليلة الامتحان لو مرفوعة)
					await showAdminParts(env, chatId, messageId, "ap:pub", code, "ap:pub", true);
				} else {
					await showAdminSubjects(env, chatId, messageId, "ap:pub", "ap:menu");
				}
				break;
			}
			if (a === "pub2") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const part = await getPart(db, code, partNo);
				if (!part) {
					await show(env, chatId, messageId, "مفيش الجزء ده.", kb([[{ text: "⬅️ رجوع", callback_data: `ap:pub:${code}` }]]));
					break;
				}
				const [vd, fd] = await Promise.all([
					db.prepare("SELECT status, COUNT(*) AS c FROM videos WHERE part_id = ? GROUP BY status").bind(part.id).all<{ status: string; c: number }>(),
					db.prepare("SELECT status, COUNT(*) AS c FROM part_files WHERE part_id = ? GROUP BY status").bind(part.id).all<{ status: string; c: number }>(),
				]);
				const cnt = (rs: { status: string; c: number }[], st: string): number => rs.find((r) => r.status === st)?.c ?? 0;
				const vLive = cnt(vd.results ?? [], "live");
				const vDraft = cnt(vd.results ?? [], "draft");
				const fLive = cnt(fd.results ?? [], "live");
				const fDraft = cnt(fd.results ?? [], "draft");
				await show(
					env,
					chatId,
					messageId,
					`📤 نشر جزء ${partNo} من ${code}\n\n🎬 فيديوهات: ${vLive} لايف · ${vDraft} مسودة\n📄 ملفات: ${fLive} لايف · ${fDraft} مسودة\n\nالنشر هيقلب المسودات كلها لايف ويبعت إشعار للمشتركين.`,
					kb([
						[{ text: "📤 نشر دلوقتي", callback_data: `ap:pub3:${code}:${partNo}`, style: "primary" }],
						[{ text: "⬅️ رجوع", callback_data: `ap:pub:${code}` }],
					])
				);
				break;
			}
			if (a === "pub3") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const part = await getPart(db, code, partNo);
				if (!part) {
					await show(env, chatId, messageId, "مفيش الجزء ده.", undefined);
					break;
				}
				const out = await publishPart(env, code, partNo);
				await show(
					env,
					chatId,
					messageId,
					`نشرت الجزء ${partNo} من ${code} ✅\nالتنبيهات هتتبعت لـ ${out.notifyCount} طالب على دفعات.`,
					kb([
						[{ text: "📤 انشر جزء تاني", callback_data: "ap:pub" }],
						[{ text: "⬅️ رجوع للوحة", callback_data: "ap:menu" }],
					])
				);
				if (out.notifyCount > 0) {
					ctx.waitUntil(notifyStudents(env, code, partNo, out.tgIds));
				}
				break;
			}
			if (a === "pub2a") {
				// 🌙 ليلة الامتحان — تأكيد النشر
				const code = (seg[2] ?? "").toLowerCase();
				const sub = await db.prepare("SELECT code FROM subjects WHERE code = ?").bind(code).first<{ code: string }>();
				if (!sub) {
					await show(env, chatId, messageId, "مفيش مادة بالكود ده.", undefined);
					break;
				}
				const sf = await db
					.prepare("SELECT status FROM subject_files WHERE subject_code = ? AND file_key = 'review'")
					.bind(code)
					.first<{ status: string }>();
				if (!sf) {
					await show(env, chatId, messageId, "مفيش ملف ليلة امتحان مرفوع للمادة دي.", kb([[{ text: "⬅️ رجوع", callback_data: `ap:pub:${code}` }]]));
					break;
				}
				await show(
					env,
					chatId,
					messageId,
					`🌙 ليلة الامتحان — ${code}\nالحالة: ${sf.status === "live" ? "لايف ✅" : "مسودة ⏳"}\n\nالنشر هيقلب المسودة لايف (من غير إشعارات).`,
					kb([
						[{ text: "📤 نشر دلوقتي", callback_data: `ap:pub3a:${code}`, style: "primary" }],
						[{ text: "⬅️ رجوع", callback_data: `ap:pub:${code}` }],
					])
				);
				break;
			}
			if (a === "pub3a") {
				const code = (seg[2] ?? "").toLowerCase();
				const res = await db
					.prepare("UPDATE subject_files SET status = 'live' WHERE subject_code = ? AND status = 'draft'")
					.bind(code)
					.run();
				await show(
					env,
					chatId,
					messageId,
					(res.meta?.changes ?? 0) > 0
						? `نشرت ملف ليلة الامتحان بتاع ${code} ✅`
						: `ملف ليلة الامتحان بتاع ${code} نشر خلاص.`,
					kb([
						[{ text: "📤 انشر حاجة تانية", callback_data: "ap:pub" }],
						[{ text: "⬅️ رجوع للوحة", callback_data: "ap:menu" }],
					])
				);
				break;
			}
			if (a === "puball") {
				// 📤 نشر الكل — شاشة ملخص قبل التنفيذ، ومفيش تنفيذ من غير تأكيد
				// الأجزاء المسودة الفاضية (من غير فيديو ولا ملف) مش هتتنشر
				const [vd, fd, pd, sd, pq] = await Promise.all([
					db.prepare("SELECT COUNT(*) AS c FROM videos WHERE status = 'draft'").first<{ c: number }>(),
					db.prepare("SELECT COUNT(*) AS c FROM part_files WHERE status = 'draft'").first<{ c: number }>(),
					db.prepare("SELECT COUNT(*) AS c FROM parts WHERE status = 'draft'").first<{ c: number }>(),
					db.prepare("SELECT COUNT(*) AS c FROM subject_files WHERE status = 'draft'").first<{ c: number }>(),
					db.prepare(`SELECT COUNT(*) AS c FROM parts p WHERE p.status = 'draft' AND ${PART_HAS_CONTENT_SQL}`).first<{ c: number }>(),
				]);
				const v = vd?.c ?? 0;
				const f = fd?.c ?? 0;
				const pTotal = pd?.c ?? 0;
				const sfd = sd?.c ?? 0;
				const pReady = pq?.c ?? 0;
				const pEmpty = pTotal - pReady;
				if (v + f + sfd + pReady === 0) {
					await show(env, chatId, messageId, "مفيش حاجة مسودة أصلاً 👌", kb([[{ text: "⬅️ رجوع", callback_data: "ap:menu" }]]));
					break;
				}
				await show(
					env,
					chatId,
					messageId,
					`📤 نشر الكل — في كل المواد والأجزاء مرة واحدة:\n\n🎬 فيديوهات مسودة: ${v}\n📄 ملفات مسودة: ${f}\n🌙 ليلة الامتحان مسودة: ${sfd}\n🧩 أجزاء هتتنشر (فيها محتوى): ${pReady}\n🫙 أجزاء فاضية هتفضل مسودة: ${pEmpty}\n\nكل جزء هيتنشر هيبعت إشعاره لمشتركيه زي /publish بالظبط.`,
					kb([
						[{ text: "✅ أيوه، انشر الكل", callback_data: "ap:puball2", style: "primary" }],
						[{ text: "❌ إلغاء", callback_data: "ap:menu" }],
					])
				);
				break;
			}
			if (a === "puball2") {
				// التنفيذ: كل المسودات → لايف، والأجزاء المسودة الفاضية تفضل مسودة
				const [rv, rf, rs] = await Promise.all([
					db.prepare("UPDATE videos SET status = 'live' WHERE status = 'draft'").run(),
					db.prepare("UPDATE part_files SET status = 'live' WHERE status = 'draft'").run(),
					db.prepare("UPDATE subject_files SET status = 'live' WHERE status = 'draft'").run(),
				]);
				const vidCount = rv.meta?.changes ?? 0;
				const fileCount = (rf.meta?.changes ?? 0) + (rs.meta?.changes ?? 0);
				// بس الأجزاء اللي فيها فعلاً فيديو أو ملف — الفاضية تفضل مسودة
				const readyParts = await db
					.prepare(
						`SELECT p.id, p.subject_code, p.part_no FROM parts p
						 WHERE p.status = 'draft' AND ${PART_HAS_CONTENT_SQL}
						 ORDER BY p.subject_code, p.part_no`
					)
					.all<{ id: number; subject_code: string; part_no: number }>();
				let partsCount = 0;
				let totalNotified = 0;
				for (const dp of readyParts.results ?? []) {
					await db.prepare("UPDATE parts SET status = 'live' WHERE id = ?").bind(dp.id).run();
					partsCount++;
					const targets = await db
						.prepare(
							`SELECT DISTINCT s.tg_id FROM watch_events w
							 JOIN students s ON s.id = w.student_id
							 WHERE w.event = 'notify' AND w.part_id = ?
							   AND s.blocked_at IS NULL AND s.deleted_at IS NULL`
						)
						.bind(dp.id)
						.all<{ tg_id: number }>();
					const tgIds = (targets.results ?? []).map((r) => r.tg_id);
					totalNotified += tgIds.length;
					if (tgIds.length > 0) {
						ctx.waitUntil(notifyStudents(env, dp.subject_code, dp.part_no, tgIds));
					}
				}
				await show(
					env,
					chatId,
					messageId,
					`نشرت الكل ✅\n\n🎬 فيديوهات اتنشرت: ${vidCount}\n📄 ملفات اتنشرت: ${fileCount}\n🧩 أجزاء اتنشرت: ${partsCount}\n🔔 إشعارات اتبعتت لـ ${totalNotified} مشترك`,
					kb([
						[{ text: "📤 نشر جزء واحد", callback_data: "ap:pub" }],
						[{ text: "⬅️ رجوع للوحة", callback_data: "ap:menu" }],
					])
				);
				break;
			}

			// 🗑️ حذف فيديو
			if (a === "dv") {
				const code = (seg[2] ?? "").toLowerCase();
				if (code) {
					await showAdminParts(env, chatId, messageId, "ap:dv", code, "ap:dv");
				} else {
					await showAdminSubjects(env, chatId, messageId, "ap:dv", "ap:menu");
				}
				break;
			}
			if (a === "dv2") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const part = await getPart(db, code, partNo);
				if (!part) {
					await show(env, chatId, messageId, "مفيش الجزء ده.", undefined);
					break;
				}
				const vids = await db
					.prepare("SELECT idx, status FROM videos WHERE part_id = ? AND idx > 0 ORDER BY idx")
					.bind(part.id)
					.all<{ idx: number; status: string }>();
				const rows: KbButton[][] = (vids.results ?? []).map((v) => [
					{ text: `فيديو ${v.idx} ${v.status === "live" ? "✅" : "⏳"}`, callback_data: `ap:dv3:${code}:${partNo}:${v.idx}` },
				]);
				rows.push([{ text: "⬅️ رجوع", callback_data: `ap:dv:${code}` }]);
				await show(
					env,
					chatId,
					messageId,
					(vids.results ?? []).length > 0 ? `فيديوهات الجزء ${partNo} من ${code} — اختار اللي هتمسحه:` : "مفيش فيديوهات في الجزء ده.",
					kb(rows)
				);
				break;
			}
			if (a === "dv3") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const idx = Number(seg[4]);
				if (!Number.isInteger(idx)) break;
				await show(
					env,
					chatId,
					messageId,
					`هتمسح فيديو ${idx} من ${code} الجزء ${partNo}.\nالرسالة الأصلية في القناة هتفضل موجودة.\nمتأكد؟`,
					kb([
						[{ text: "🗑️ أيوه، امسح", callback_data: `ap:dv4:${code}:${partNo}:${idx}`, style: "danger" }],
						[{ text: "لأ، رجعت بالي", callback_data: `ap:dv2:${code}:${partNo}` }],
					])
				);
				break;
			}
			if (a === "dv4") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const idx = Number(seg[4]);
				const part = await getPart(db, code, partNo);
				if (!part || !Number.isInteger(idx)) break;
				const res = await db
					.prepare("DELETE FROM videos WHERE part_id = ? AND idx = ? AND idx > 0")
					.bind(part.id, idx)
					.run();
				const done = (res.meta?.changes ?? 0) > 0;
				await show(
					env,
					chatId,
					messageId,
					done
						? `اتمسح فيديو ${idx} من ${code} الجزء ${partNo} ✅\nارفع الجديد بكابشن ${code}-${partNo}-${String(idx).padStart(2, "0")} وبعدين انشر الجزء.`
						: "مفيش فيديو بالرقم ده.",
					kb([[{ text: "⬅️ رجوع", callback_data: `ap:dv2:${code}:${partNo}` }]])
				);
				break;
			}

			// 🗑️ حذف ملف
			if (a === "df") {
				const code = (seg[2] ?? "").toLowerCase();
				if (code) {
					await showAdminParts(env, chatId, messageId, "ap:df", code, "ap:df", false, true);
				} else {
					await showAdminSubjects(env, chatId, messageId, "ap:df", "ap:menu");
				}
				break;
			}
			if (a === "df2") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const part = await getPart(db, code, partNo);
				if (!part) {
					await show(env, chatId, messageId, "مفيش الجزء ده.", undefined);
					break;
				}
				const fils = await db
					.prepare(
						"SELECT file_key, status FROM part_files WHERE part_id = ? ORDER BY CASE WHEN file_key = 'pdf' THEN 0 ELSE 1 END, file_key"
					)
					.bind(part.id)
					.all<{ file_key: string; status: string }>();
				const rows: KbButton[][] = (fils.results ?? []).map((f) => [
					{ text: `${partFileLabel(f.file_key)} ${f.status === "live" ? "✅" : "⏳"}`, callback_data: `ap:df3:${code}:${partNo}:${f.file_key}` },
				]);
				rows.push([{ text: "⬅️ رجوع", callback_data: `ap:df:${code}` }]);
				await show(
					env,
					chatId,
					messageId,
					(fils.results ?? []).length > 0 ? `ملفات الجزء ${partNo} من ${code} — اختار اللي هتمسحه:` : "مفيش ملفات في الجزء ده.",
					kb(rows)
				);
				break;
			}
			if (a === "df3") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const key = (seg[4] ?? "").toLowerCase();
				if (!/^[a-z]{1,20}$/.test(key)) break;
				await show(
					env,
					chatId,
					messageId,
					`هتمسح الملف "${partFileLabel(key)}" من ${code} الجزء ${partNo}.\nمتأكد؟`,
					kb([
						[{ text: "🗑️ أيوه، امسح", callback_data: `ap:df4:${code}:${partNo}:${key}`, style: "danger" }],
						[{ text: "لأ، رجعت بالي", callback_data: `ap:df2:${code}:${partNo}` }],
					])
				);
				break;
			}
			if (a === "df4") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const key = (seg[4] ?? "").toLowerCase();
				const part = await getPart(db, code, partNo);
				if (!part || !/^[a-z]{1,20}$/.test(key)) break;
				const res = await db
					.prepare("DELETE FROM part_files WHERE part_id = ? AND file_key = ?")
					.bind(part.id, key)
					.run();
				await show(
					env,
					chatId,
					messageId,
					(res.meta?.changes ?? 0) > 0
						? `اتمسح الملف (${key}) من ${code} الجزء ${partNo} ✅\nارفع الجديد بكابشن ${code}-${partNo}-${key} وبعدين انشر الجزء.`
						: "مفيش ملف بالمفتاح ده.",
					kb([[{ text: "⬅️ رجوع", callback_data: `ap:df2:${code}:${partNo}` }]])
				);
				break;
			}
			if (a === "dfs") {
				// 🌙 حذف ملف ليلة الامتحان — تأكيد بنفس نمط الحذف
				const code = (seg[2] ?? "").toLowerCase();
				const sf = await db
					.prepare("SELECT status FROM subject_files WHERE subject_code = ? AND file_key = 'review'")
					.bind(code)
					.first<{ status: string }>();
				if (!sf) {
					await show(env, chatId, messageId, "مفيش ملف ليلة امتحان للمادة دي أصلاً.", kb([[{ text: "⬅️ رجوع", callback_data: `ap:df:${code}` }]]));
					break;
				}
				await show(
					env,
					chatId,
					messageId,
					`هتمسح ملف ليلة الامتحان بتاع ${code} (الحالة: ${sf.status === "live" ? "لايف ✅" : "مسودة ⏳"}).\nالرسالة الأصلية في القناة هتفضل موجودة.\nمتأكد؟`,
					kb([
						[{ text: "🗑️ أيوه، امسح", callback_data: `ap:dfs2:${code}`, style: "danger" }],
						[{ text: "لأ، رجعت بالي", callback_data: `ap:df:${code}` }],
					])
				);
				break;
			}
			if (a === "dfs2") {
				// التنفيذ: مسح الصف من subject_files — زرار 🌙 هيختفي من تراك الملفات
				const code = (seg[2] ?? "").toLowerCase();
				const res = await db
					.prepare("DELETE FROM subject_files WHERE subject_code = ? AND file_key = 'review'")
					.bind(code)
					.run();
				await show(
					env,
					chatId,
					messageId,
					(res.meta?.changes ?? 0) > 0
						? `اتمسح ملف ليلة الامتحان بتاع ${code} ✅\nارفع الجديد بكابشن ${code}-all-review وبعدين انشره.`
						: "مفيش ملف ليلة امتحان بالاسم ده.",
					kb([[{ text: "⬅️ رجوع", callback_data: `ap:df:${code}` }]])
				);
				break;
			}
			if (a === "dva") {
				// 🗑️ حذف فيديوهات جزء كامل
				const code = (seg[2] ?? "").toLowerCase();
				if (code) {
					// ap:dva:<code> — قايمة أجزاء المادة
					await showAdminParts(env, chatId, messageId, "ap:dva", code, "ap:dva");
				} else {
					// ap:dva — قايمة المواد
					await showAdminSubjects(env, chatId, messageId, "ap:dva", "ap:menu");
				}
				break;
			}
			if (a === "dva2") {
				// شاشة التأكيد — بعدد الفيديوهات اللي هتتحذف بالظبط
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const part = await getPart(db, code, partNo);
				if (!part) {
					await show(env, chatId, messageId, "مفيش الجزء ده.", undefined);
					break;
				}
				const vids = await db
					.prepare("SELECT COUNT(*) AS c FROM videos WHERE part_id = ? AND idx > 0")
					.bind(part.id)
					.first<{ c: number }>();
				const cnt = vids?.c ?? 0;
				if (cnt === 0) {
					await show(env, chatId, messageId, "الجزء ده مفيهوش فيديوهات أصلاً", kb([[{ text: "⬅️ رجوع", callback_data: `ap:dva:${code}` }]]));
					break;
				}
				await show(
					env,
					chatId,
					messageId,
					`هتمسح كل فيديوهات الجزء ${partNo} من ${code} — ${cnt} فيديو.\nالجزء نفسه هيفضل موجود وحالته زي ما هي، والملفات ميتلمسوش.\nرسايل قناة UniMate Data هتفضل زي ما هي.\nمتأكد؟`,
					kb([
						[{ text: "🗑️ أيوه، امسح الكل", callback_data: `ap:dva3:${code}:${partNo}`, style: "danger" }],
						[{ text: "لأ، رجعت بالي", callback_data: `ap:dva:${code}` }],
					])
				);
				break;
			}
			if (a === "dva3") {
				// التنفيذ: مسح كل فيديوهات الجزء — الجزء نفسه والملفات زي ما هم
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const part = await getPart(db, code, partNo);
				if (!part) break;
				const res = await db
					.prepare("DELETE FROM videos WHERE part_id = ? AND idx > 0")
					.bind(part.id)
					.run();
				await show(
					env,
					chatId,
					messageId,
					`اتمسحوا ${res.meta?.changes ?? 0} فيديو من الجزء ${partNo} من ${code} ✅\nلو هتعيد الرفع، استخدم نفس الكابشنات بالشكل ${code}-${partNo}-01 و ${code}-${partNo}-02 وهكذا، وبعدين انشر الجزء.`,
					kb([[{ text: "⬅️ رجوع", callback_data: `ap:dva:${code}` }]])
				);
				break;
			}

			// أقسام الأونر بس — الـ handler هو اللي بيفرض الصلاحية مش إخفاء الزرار
			if (a === "sd" || a === "exp" || a === "bak" || a === "adm" || a === "admadd" || a === "admr" || a === "admr2") {
				if (!owner) {
					await show(env, chatId, messageId, "القسم ده للأونر بس 🙂", undefined);
					break;
				}
			}
			if (a === "sd") {
				const code = (seg[2] ?? "").toLowerCase();
				if (code) {
					await showAdminParts(env, chatId, messageId, "ap:sd", code, "ap:sd");
				} else {
					await showAdminSubjects(env, chatId, messageId, "ap:sd", "ap:menu");
				}
				break;
			}
			if (a === "sd2") {
				const code = (seg[2] ?? "").toLowerCase();
				const partNo = Number(seg[3]);
				const part = await getPart(db, code, partNo);
				if (!part) {
					await show(env, chatId, messageId, "مفيش الجزء ده.", undefined);
					break;
				}
				await db
					.prepare(
						"INSERT INTO admin_state (tg_id, action) VALUES (?, ?) ON CONFLICT(tg_id) DO UPDATE SET action = excluded.action, created_at = datetime('now')"
					)
					.bind(cb.from.id, `setdate:${code}:${partNo}`)
					.run();
				await show(
					env,
					chatId,
					messageId,
					`🗓️ اكتب تاريخ نزول الجزء ${partNo} من ${code} بصيغة YYYY-MM-DD\n(اكتب: إلغاء عشان تلغي)`,
					kb([[{ text: "⬅️ رجوع", callback_data: "ap:menu" }]])
				);
				break;
			}
			if (a === "exp") {
				await exportStudentsCsv(env, chatId);
				break;
			}
			if (a === "bak") {
				const today = new Date().toISOString().slice(0, 10);
				await show(
					env,
					chatId,
					messageId,
					"🗄️ النسخة الاحتياطية بتتعمل من جهاز المهندس بالأمر ده:\n" +
						`npx wrangler d1 export bot-db --remote --output=./backup-${today}.sql\n` +
						"اتأكد إن آخر ملف نسخة مش أقدم من أسبوع.",
					kb([[{ text: "⬅️ رجوع", callback_data: "ap:menu" }]])
				);
				break;
			}
			if (a === "adm") {
				const admins = await db
					.prepare("SELECT tg_id, name, role FROM admins ORDER BY role, tg_id")
					.all<{ tg_id: number; name: string | null; role: string }>();
				const lines = (admins.results ?? []).map((r) => `• ${r.role === "owner" ? "👑" : "🛡️"} ${r.name ?? "بدون اسم"} — ${r.tg_id}`);
				const rows: KbButton[][] = [[{ text: "➕ ضيف أدمن", callback_data: "ap:admadd", style: "primary" }]];
				for (const r of admins.results ?? []) {
					if (r.role !== "owner") {
						rows.push([{ text: `🗑️ شيل ${(r.name ?? String(r.tg_id)).slice(0, 20)}`, callback_data: `ap:admr:${r.tg_id}` }]);
					}
				}
				rows.push([{ text: "⬅️ رجوع", callback_data: "ap:menu" }]);
				await show(env, chatId, messageId, `👑 إدارة الأدمنز\n\n${lines.length > 0 ? lines.join("\n") : "مفيش أدمنز مسجلين."}`, kb(rows));
				break;
			}
			if (a === "admadd") {
				await db
					.prepare(
						"INSERT INTO admin_state (tg_id, action) VALUES (?, ?) ON CONFLICT(tg_id) DO UPDATE SET action = excluded.action, created_at = datetime('now')"
					)
					.bind(cb.from.id, "addadmin")
					.run();
				await show(
					env,
					chatId,
					messageId,
					"➕ ابعت tg_id بتاع الأدمن الجديد كرسالة عادية\n(اكتب: إلغاء عشان تلغي)",
					kb([[{ text: "⬅️ رجوع", callback_data: "ap:menu" }]])
				);
				break;
			}
			if (a === "admr") {
				const tgId = Number(seg[2]);
				if (!Number.isInteger(tgId)) break;
				await show(
					env,
					chatId,
					messageId,
					`هتشيل ${tgId} من الأدمنز.\nمتأكد؟`,
					kb([
						[{ text: "🗑️ أيوه، شيله", callback_data: `ap:admr2:${tgId}`, style: "danger" }],
						[{ text: "لأ، رجعت بالي", callback_data: "ap:adm" }],
					])
				);
				break;
			}
			if (a === "admr2") {
				const tgId = Number(seg[2]);
				if (!Number.isInteger(tgId)) break;
				const res = await db.prepare("DELETE FROM admins WHERE tg_id = ? AND role != 'owner'").bind(tgId).run();
				await show(
					env,
					chatId,
					messageId,
					(res.meta?.changes ?? 0) > 0 ? `شيلت ${tgId} من الأدمنز ✅` : "مش لاقي أدمن بالرقم ده (والأونر مش بيتشال).",
					kb([[{ text: "⬅️ رجوع", callback_data: "ap:adm" }]])
				);
				break;
			}
			break;
		}

		case "del": {
			if (seg[1] === "yes") {
				// مسح نهائي: الطالب + حركاته + إجاباته، ولما يرجع يبدأ من الأول
				await db.prepare("DELETE FROM watch_events WHERE student_id = ?").bind(studentId).run();
				await db.prepare("DELETE FROM feedback WHERE student_id = ?").bind(studentId).run();
				await db.prepare("DELETE FROM students WHERE id = ?").bind(studentId).run();
				await tg(env, "sendMessage", {
					chat_id: chatId,
					text: "بياناتك اتشالت من عندي بالكامل. لو رجعت تاني هتبدأ من الأول.",
				});
			} else if (seg[1] === "no") {
				await tg(env, "sendMessage", { chat_id: chatId, text: "تمام، مفيش حاجة اتمسحت." });
			}
			break;
		}

		default:
			break;
	}
	ctx;
}

// ---------------------------------------------------------------------------
// Text commands
// ---------------------------------------------------------------------------

async function handleMessage(env: Env, message: TgMessage, ctx: ExecutionContext): Promise<void> {
	const from = message.from;
	if (!from) return;
	const text = (message.text ?? "").trim();
	if (!text) return; // ملصقات وصور — رد القائمة

	const db = env.DB;
	const chatId = message.chat.id;
	const studentId = await ensureStudent(db, from);

	if (!text.startsWith("/")) {
		// خطوة منتظرة من لوحة الأدمن (تاريخ / tg_id) — بتتحقق من الصلاحية لحظة الكتابة
		const pend = await db.prepare("SELECT 1 AS x FROM admin_state WHERE tg_id = ?").bind(from.id).first<{ x: number }>();
		if (pend) {
			await handleAdminPending(env, chatId, from.id, text);
			return;
		}
		// أزرار كيبورد الفيديو بتبعت نصوص — بنعاملها كأوامر تنقل مش رسايل غريبة
		if (text === "التالي ⏭️" || text === "⏮️ السابق") {
			await handleVideoPageNav(env, chatId, studentId, text === "التالي ⏭️" ? 1 : -1);
			return;
		}
		if (/^\d{1,3}$/.test(text)) {
			// رقم فيديو من كيبورد الأرقام
			await handleVideoNumber(env, chatId, studentId, Number(text));
			return;
		}
		if (text === "✅ خلصت الجزء") {
			await handleVideoDoneText(env, chatId, studentId);
			return;
		}
		if (text === "⬅️ رجوع") {
			await handleVideoBackText(env, chatId, studentId);
			return;
		}
		// أي رسالة مش مفهومة → القائمة الرئيسية، مش رسالة خطأ
		await sendMenu(env, chatId);
		return;
	}

	const parts = text.split(/\s+/);
	const command = parts[0].replace(/@[\w_]+$/, "").toLowerCase();
	const args = parts.slice(1);
	const role = await getAdminRole(db, from.id);

	// بوابة الاشتراك الإجباري — الأدمنز بيتخطوها من جوه، و /whoami و /delete مستثنيين
	// (الطالب لازم يقدر يمسح بياناته من غير ما يشترك)
	if (command !== "/whoami" && command !== "/delete" && !(await requireChannel(env, chatId, from.id, studentId))) return;

	switch (command) {
		case "/start": {
			await db.prepare("INSERT INTO watch_events (student_id, event) VALUES (?, 'open')").bind(studentId).run();
			await db.prepare("DELETE FROM admin_state WHERE tg_id = ?").bind(from.id).run();
			const vctx = await getVideoCtx(db, studentId);
			if (vctx && vctx.last_msg_id !== null) {
				// كيبورد الفيديو لسه مفتوح — بنشيله الأول ونبعت الترحيب من غير تكرار
				await tg(env, "sendMessage", { chat_id: chatId, text: "أهلاً بيك 👋", reply_markup: REMOVE_KB });
				await db.prepare("UPDATE students SET last_msg_id = NULL WHERE id = ?").bind(studentId).run();
				await sendMenu(env, chatId, from.id, true);
			} else {
				await sendMenu(env, chatId, from.id);
			}
			return;
		}

		case "/whoami": {
			await tg(env, "sendMessage", { chat_id: chatId, text: `tg_id بتاعك: ${from.id}` });
			return;
		}

		case "/delete": {
			if (args.length === 0) {
				// الطالب بيمسح بياناته هو — تأكيد بزرارين
				await tg(env, "sendMessage", {
					chat_id: chatId,
					text: "هتمسح كل حاجة بتاعتك: حركاتك وإجاباتك وصفك كله. ولو رجعت تاني هتبدأ من الأول.\nمتأكد؟",
					reply_markup: kb([
						[
							{ text: "أيوه، امسح", callback_data: "del:yes", style: "danger" },
							{ text: "لأ، رجعت بالي", callback_data: "del:no" },
						],
					]),
				});
				return;
			}
			// /delete <tg_id> و /delete <tg_id> purge — للأونر بس
			if (role !== "owner") {
				await sendMenu(env, chatId);
				return;
			}
			const target = Number(args[0]);
			if (!Number.isInteger(target)) {
				await tg(env, "sendMessage", { chat_id: chatId, text: "استخدام: /delete <tg_id> أو /delete <tg_id> purge" });
				return;
			}
			await purgeStudent(db, target);
			await tg(env, "sendMessage", { chat_id: chatId, text: `مسحت بيانات الطالب ${target} نهائيًا.` });
			return;
		}

		case "/stats": {
			if (!isAdminRole(role)) {
				await sendMenu(env, chatId);
				return;
			}
			await sendStats(env, chatId);
			return;
		}

		case "/export": {
			if (!isAdminRole(role)) {
				await sendMenu(env, chatId);
				return;
			}
			if (role !== "owner") {
				// مقفول على الأونر بس عشان ميتخطاش اللوحة بكتابة الأمر
				await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للأونر بس 🙂" });
				return;
			}
			if (args[0] === "events") {
				if (role !== "owner") {
					await sendMenu(env, chatId);
					return;
				}
				await exportEventsCsv(env, chatId);
				return;
			}
			await exportStudentsCsv(env, chatId);
			return;
		}

		case "/publish": {
			if (!isAdminRole(role)) {
				await sendMenu(env, chatId);
				return;
			}
			const code = (args[0] ?? "").toLowerCase();
			if ((args[1] ?? "").toLowerCase() === "all") {
				// نشر ملف المادة كلها (ليلة الامتحان)
				const sub = await db.prepare("SELECT code FROM subjects WHERE code = ?").bind(code).first<{ code: string }>();
				if (!sub) {
					await tg(env, "sendMessage", { chat_id: chatId, text: "استخدام: /publish <code> all — والمادة لازم تكون موجودة في الداتا." });
					return;
				}
				const res = await db
					.prepare("UPDATE subject_files SET status = 'live' WHERE subject_code = ? AND status = 'draft'")
					.bind(code)
					.run();
				await tg(env, "sendMessage", {
					chat_id: chatId,
					text:
						(res.meta?.changes ?? 0) > 0
							? `نشرت ملف ليلة الامتحان بتاع ${code} ✅`
							: `ملف ليلة الامتحان بتاع ${code} نشر خلاص (أو مش مرفوع أصلًا).`,
				});
				return;
			}
			const partNo = Number(args[1]);
			const part = await getPart(db, code, partNo);
			if (!part) {
				await tg(env, "sendMessage", { chat_id: chatId, text: "استخدام: /publish <code> <part_no> — والجزء لازم يكون موجود في الداتا." });
				return;
			}
			const out = await publishPart(env, code, partNo);
			await tg(env, "sendMessage", {
				chat_id: chatId,
				text: `نشرت الجزء ${partNo} من ${code} ✅\nالتنبيهات هتتبعت لـ ${out.notifyCount} طالب على دفعات.`,
			});
			if (out.notifyCount > 0) {
				ctx.waitUntil(notifyStudents(env, code, partNo, out.tgIds));
			}
			return;
		}

		case "/setdate": {
			if (!isAdminRole(role)) {
				await sendMenu(env, chatId);
				return;
			}
			if (role !== "owner") {
				// مقفول على الأونر بس عشان ميتخطاش اللوحة بكتابة الأمر
				await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للأونر بس 🙂" });
				return;
			}
			const code = (args[0] ?? "").toLowerCase();
			const partNo = Number(args[1]);
			const date = args[2] ?? "";
			if (!code || !Number.isInteger(partNo) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
				await tg(env, "sendMessage", { chat_id: chatId, text: "استخدام: /setdate <code> <part_no> YYYY-MM-DD" });
				return;
			}
			const res = await db
				.prepare("UPDATE parts SET release_date = ? WHERE subject_code = ? AND part_no = ?")
				.bind(date, code, partNo)
				.run();
			if ((res.meta?.changes ?? 0) === 0) {
				await tg(env, "sendMessage", { chat_id: chatId, text: `مفيش جزء ${partNo} من ${code}.` });
			} else {
				await tg(env, "sendMessage", { chat_id: chatId, text: `ظبطت تاريخ الجزء ${partNo} من ${code}: ${fmtDate(date)}` });
			}
			return;
		}

		case "/delvideo": {
			if (!isAdminRole(role)) {
				await sendMenu(env, chatId);
				return;
			}
			const code = (args[0] ?? "").toLowerCase();
			const partNo = Number(args[1]);
			const idx = Number(args[2]);
			if (!code || !Number.isInteger(partNo) || !Number.isInteger(idx) || idx < 1) {
				await tg(env, "sendMessage", { chat_id: chatId, text: "استخدام: /delvideo <code> <part_no> <idx> — مثال: /delvideo elec 2 1" });
				return;
			}
			const part = await getPart(db, code, partNo);
			if (!part) {
				await tg(env, "sendMessage", { chat_id: chatId, text: `مفيش جزء ${partNo} من ${code}.` });
				return;
			}
			// مسح الفيديو بس — حالة الجزء (live) زي ما هي
			const res = await db
				.prepare("DELETE FROM videos WHERE part_id = ? AND idx = ? AND idx > 0")
				.bind(part.id, idx)
				.run();
			if ((res.meta?.changes ?? 0) === 0) {
				await tg(env, "sendMessage", { chat_id: chatId, text: `مفيش فيديو رقم ${idx} في الجزء ده.` });
			} else {
				await tg(env, "sendMessage", {
					chat_id: chatId,
					text: `اتمسح فيديو رقم ${idx} من ${code} الجزء ${partNo} ✅\nارفع الجديد بنفس الكابشن ${code}-${partNo}-${String(idx).padStart(2, "0")} وبعدين /publish ${code} ${partNo}`,
				});
			}
			return;
		}

		case "/backup": {
			if (!isAdminRole(role)) {
				await sendMenu(env, chatId);
				return;
			}
			if (role !== "owner") {
				// مقفول على الأونر بس عشان ميتخطاش اللوحة بكتابة الأمر
				await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للأونر بس 🙂" });
				return;
			}
			const today = new Date().toISOString().slice(0, 10);
			await tg(env, "sendMessage", {
				chat_id: chatId,
				text:
					"🗄️ النسخة الاحتياطية بتتعمل من جهاز المهندس بالأمر ده:\n" +
					`npx wrangler d1 export bot-db --remote --output=./backup-${today}.sql\n` +
					"اتأكد إن آخر ملف نسخة مش أقدم من أسبوع.",
			});
			return;
		}

		case "/admin": {
			// اللوحة للأدمن والأونر — ولو فيه args يبقى أوامر إدارة الأدمنز النصية (أونر بس)
			if (!isAdminRole(role)) {
				await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده متاح لفريق البوت بس 🙂" });
				return;
			}
			if (args.length > 0) {
				if (role !== "owner") {
					await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للأونر بس 🙂" });
					return;
				}
				await handleAdminCommand(env, chatId, args);
				return;
			}
			await showAdminMenu(env, chatId, undefined, role === "owner");
			return;
		}

		default: {
			// أي أمر مش مفهوم → القائمة الرئيسية
			await sendMenu(env, chatId);
			return;
		}
	}
}

async function purgeStudent(db: D1Database, tgId: number): Promise<void> {
	const row = await db.prepare("SELECT id FROM students WHERE tg_id = ?").bind(tgId).first<{ id: number }>();
	if (!row) return;
	await db.batch([
		db.prepare("DELETE FROM watch_events WHERE student_id = ?").bind(row.id),
		db.prepare("DELETE FROM feedback WHERE student_id = ?").bind(row.id),
		db.prepare("DELETE FROM students WHERE id = ?").bind(row.id),
	]);
}

async function handleAdminCommand(env: Env, chatId: number, args: string[]): Promise<void> {
	const db = env.DB;
	const sub = args[0] ?? "";
	if (sub === "add") {
		const target = Number(args[1]);
		if (!Number.isInteger(target)) {
			await tg(env, "sendMessage", { chat_id: chatId, text: "استخدام: /admin add <tg_id> admin" });
			return;
		}
		await db
			.prepare(
				`INSERT INTO admins (tg_id, role) VALUES (?, 'admin')
				 ON CONFLICT(tg_id) DO UPDATE SET role = 'admin'`
			)
			.bind(target)
			.run();
		await tg(env, "sendMessage", { chat_id: chatId, text: `ضفت ${target} أدمن.` });
		return;
	}
	if (sub === "remove") {
		const target = Number(args[1]);
		if (!Number.isInteger(target)) {
			await tg(env, "sendMessage", { chat_id: chatId, text: "استخدام: /admin remove <tg_id>" });
			return;
		}
		const res = await db.prepare("DELETE FROM admins WHERE tg_id = ? AND role != 'owner'").bind(target).run();
		if ((res.meta?.changes ?? 0) === 0) {
			await tg(env, "sendMessage", { chat_id: chatId, text: `${target} مش أدمن (أو أونر مش بيتشال).` });
		} else {
			await tg(env, "sendMessage", { chat_id: chatId, text: `شيلت ${target} من الأدمن.` });
		}
		return;
	}
	if (sub === "list") {
		const rows = await db.prepare("SELECT tg_id, name, role FROM admins ORDER BY role, tg_id").all<{
			tg_id: number;
			name: string | null;
			role: string;
		}>();
		const lines = (rows.results ?? []).map((r) => `• ${r.tg_id} — ${r.name ?? "بدون اسم"} — ${r.role}`);
		await tg(env, "sendMessage", {
			chat_id: chatId,
			text: lines.length > 0 ? `الأدمنز:\n${lines.join("\n")}` : "مفيش أدمنز مسجلين.",
		});
		return;
	}
	await tg(env, "sendMessage", { chat_id: chatId, text: "استخدام: /admin add <tg_id> admin | /admin remove <tg_id> | /admin list" });
}

// ---------------------------------------------------------------------------
// لوحة الأدمن — /admin يفتح قايمة أزرار. كل ضغطة بتعيد التحقق من الصلاحية
// لحظة تنفيذها (callback_data مش بيتصدق)، والإجراءات الحساسة للأونر بس.
// ---------------------------------------------------------------------------

/** شرط جزء "مش فاضي": فيه فيديو أو ملف (مسودة أو لايف) — بيستخدمه نشر الكل. */
const PART_HAS_CONTENT_SQL =
	"(EXISTS (SELECT 1 FROM videos v WHERE v.part_id = p.id) OR EXISTS (SELECT 1 FROM part_files f WHERE f.part_id = p.id))";

/** بوابة الصلاحية: خاص + أدمن (+ أونر للإجراءات الحساسة). بترجع الدور أو null. */
async function adminGate(
	db: D1Database,
	tgId: number,
	chatType: string | undefined,
	needOwner = false
): Promise<"owner" | "admin" | null> {
	if (chatType !== "private") return null;
	const role = await getAdminRole(db, tgId);
	if (!role) return null;
	if (needOwner && role !== "owner") return null;
	return role;
}

/** الخطوة المنتظرة من اللوحة (تاريخ / tg_id) — بتتحقق من الصلاحية تاني لحظة الكتابة. */
async function handleAdminPending(env: Env, chatId: number, tgId: number, text: string): Promise<void> {
	const db = env.DB;
	const clear = async (): Promise<void> => {
		await db.prepare("DELETE FROM admin_state WHERE tg_id = ?").bind(tgId).run();
	};
	const role = await getAdminRole(db, tgId);
	if (role !== "owner") {
		// الحالة المنطوقة دي بتاعة الأونر بس — نشيلها ونتعامل كطالب عادي
		await clear();
		return;
	}
	if (text === "إلغاء" || text === "الغاء") {
		await clear();
		await tg(env, "sendMessage", { chat_id: chatId, text: "تم الإلغاء 👌" });
		return;
	}
	const pend = await db.prepare("SELECT action FROM admin_state WHERE tg_id = ?").bind(tgId).first<{ action: string }>();
	if (!pend) return;
	const act = pend.action.split(":");
	const cmd = act[0] ?? "";
	if (cmd === "setdate") {
		const code = act[1] ?? "";
		const partNo = Number(act[2]);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
			await tg(env, "sendMessage", { chat_id: chatId, text: "اكتب التاريخ بالشكل YYYY-MM-DD — أو اكتب: إلغاء" });
			return;
		}
		const res = await db
			.prepare("UPDATE parts SET release_date = ? WHERE subject_code = ? AND part_no = ?")
			.bind(text, code, partNo)
			.run();
		await clear();
		await tg(env, "sendMessage", {
			chat_id: chatId,
			text:
				(res.meta?.changes ?? 0) > 0
					? `ظبطت تاريخ الجزء ${partNo} من ${code}: ${fmtDate(text)} ✅`
					: `مفيش جزء ${partNo} من ${code}.`,
			});
		return;
	}
	if (cmd === "addadmin") {
		if (!/^\d{3,20}$/.test(text)) {
			await tg(env, "sendMessage", { chat_id: chatId, text: "ابعت tg_id أرقام بس — أو اكتب: إلغاء" });
			return;
		}
		await db
			.prepare(`INSERT INTO admins (tg_id, role) VALUES (?, 'admin') ON CONFLICT(tg_id) DO UPDATE SET role = 'admin'`)
			.bind(Number(text))
			.run();
		await clear();
		await tg(env, "sendMessage", { chat_id: chatId, text: `ضفت ${text} أدمن ✅` });
		return;
	}
	await clear();
}

/** نشر جزء: الفيديوهات والملفات من draft إلى live + الجزء لايف + عداد المستهدفين للإشعار. */
async function publishPart(env: Env, code: string, partNo: number): Promise<{ ok: boolean; notifyCount: number; tgIds: number[] }> {
	const db = env.DB;
	const part = await getPart(db, code, partNo);
	if (!part) return { ok: false, notifyCount: 0, tgIds: [] };
	await db.prepare("UPDATE videos SET status = 'live' WHERE part_id = ? AND status = 'draft'").bind(part.id).run();
	await db.prepare("UPDATE part_files SET status = 'live' WHERE part_id = ? AND status = 'draft'").bind(part.id).run();
	await db.prepare("UPDATE parts SET status = 'live' WHERE id = ?").bind(part.id).run();
	const targets = await db
		.prepare(
			`SELECT DISTINCT s.tg_id FROM watch_events w
			 JOIN students s ON s.id = w.student_id
			 WHERE w.event = 'notify' AND w.part_id = ?
			   AND s.blocked_at IS NULL AND s.deleted_at IS NULL`
		)
		.bind(part.id)
		.all<{ tg_id: number }>();
	const tgIds = (targets.results ?? []).map((r) => r.tg_id);
	return { ok: true, notifyCount: tgIds.length, tgIds };
}

/** قايمة المواد بتاعة اللوحة — prefix بيحدد الإجراء، و backData للرجوع. */
async function showAdminSubjects(
	env: Env,
	chatId: number,
	messageId: number | undefined,
	prefix: string,
	backData: string
): Promise<void> {
	const subs = await env.DB
		.prepare("SELECT code, title FROM subjects WHERE active = 1 ORDER BY order_index, code")
		.all<{ code: string; title: string }>();
	const rows: KbButton[][] = (subs.results ?? []).map((s) => [
		{ text: subjectButtonLabel(s.code, s.title), callback_data: `${prefix}:${s.code}` },
	]);
	rows.push([{ text: "⬅️ رجوع", callback_data: backData }]);
	await show(env, chatId, messageId, "اختار المادة:", rows.length > 1 ? kb(rows) : undefined);
}

/** قايمة الأجزاء بتاعة اللوحة — buttons بتتولد من prefix + "2". */
async function showAdminParts(
	env: Env,
	chatId: number,
	messageId: number | undefined,
	prefix: string,
	code: string,
	backData: string,
	withAll = false,
	withSubjectFile = false
): Promise<void> {
	const parts = await env.DB
		.prepare("SELECT part_no, status FROM parts WHERE subject_code = ? ORDER BY part_no")
		.bind(code)
		.all<{ part_no: number; status: string }>();
	const rows: KbButton[][] = (parts.results ?? []).map((p) => [
		{ text: `جزء ${p.part_no} ${p.status === "live" ? "✅" : "⏳"}`, callback_data: `${prefix}2:${code}:${p.part_no}` },
	]);
	if (withAll) {
		// 🌙 ليلة الامتحان — بيظهر في تدفق النشر بس، ولو الملف مرفوع (مسودة أو لايف)
		const allRev = await env.DB
			.prepare("SELECT status FROM subject_files WHERE subject_code = ? AND file_key = 'review'")
			.bind(code)
			.first<{ status: string }>();
		if (allRev) {
			rows.push([{ text: `🌙 ليلة الامتحان ${allRev.status === "live" ? "✅" : "⏳"}`, callback_data: `ap:pub2a:${code}` }]);
		}
	}
	if (withSubjectFile) {
		// 🌙 حذف ملف ليلة الامتحان — بيظهر في تدفق حذف الملفات بس، ولو الملف مرفوع (مسودة أو لايف)
		const sfDel = await env.DB
			.prepare("SELECT status FROM subject_files WHERE subject_code = ? AND file_key = 'review'")
			.bind(code)
			.first<{ status: string }>();
		if (sfDel) {
			rows.push([{ text: `🌙 ليلة الامتحان ${sfDel.status === "live" ? "✅" : "⏳"}`, callback_data: `ap:dfs:${code}` }]);
		}
	}
	rows.push([{ text: "⬅️ رجوع", callback_data: backData }]);
	await show(
		env,
		chatId,
		messageId,
		(parts.results ?? []).length > 0 ? `أجزاء ${code} — اختار:` : "مفيش أجزاء مسجلة للمادة دي.",
		rows.length > 1 ? kb(rows) : undefined
	);
}

async function showAdminMenu(env: Env, chatId: number, messageId: number | undefined, owner: boolean): Promise<void> {
	const rows: KbButton[][] = [
		[{ text: "📊 الإحصائيات", callback_data: "ap:stats" }],
		[{ text: "👥 الأعضاء", callback_data: "ap:m:1" }],
		[{ text: "📤 نشر جزء", callback_data: "ap:pub", style: "primary" }],
		[{ text: "📤 نشر الكل", callback_data: "ap:puball", style: "primary" }],
		[
			{ text: "🗑️ حذف فيديو", callback_data: "ap:dv" },
			{ text: "🗑️ حذف ملف", callback_data: "ap:df" },
		],
		[{ text: "🗑️ حذف فيديوهات جزء كامل", callback_data: "ap:dva" }],
	];
	if (owner) {
		// أزرار الأونر مخفية واجهة بس — الفرق الحقيقي بيتم في الـ handler
		rows.push([
			{ text: "🗓️ تحديد موعد", callback_data: "ap:sd" },
			{ text: "📥 تصدير", callback_data: "ap:exp" },
		]);
		rows.push([
			{ text: "💾 نسخة احتياطية", callback_data: "ap:bak" },
			{ text: "👑 إدارة الأدمنز", callback_data: "ap:adm" },
		]);
	}
	rows.push([{ text: "⬅️ رجوع", callback_data: "menu" }]);
	await show(env, chatId, messageId, "🛠️ لوحة الأدمن — اختار:", kb(rows));
}

async function showAdminStats(env: Env, chatId: number, messageId: number | undefined): Promise<void> {
	const db = env.DB;
	const [students, vids, parts, views, files, allrev] = await Promise.all([
		db.prepare("SELECT COUNT(*) AS c FROM students WHERE deleted_at IS NULL").first<{ c: number }>(),
		db.prepare("SELECT COUNT(*) AS c FROM videos").first<{ c: number }>(),
		db.prepare("SELECT status, COUNT(*) AS c FROM parts GROUP BY status").all<{ status: string; c: number }>(),
		db.prepare("SELECT COUNT(*) AS c FROM watch_events WHERE event = 'delivered'").first<{ c: number }>(),
		db.prepare("SELECT COUNT(*) AS c FROM part_files").first<{ c: number }>(),
		db.prepare("SELECT COUNT(*) AS c FROM subject_files WHERE status = 'live'").first<{ c: number }>(),
	]);
	const pl = (parts.results ?? []).find((r) => r.status === "live")?.c ?? 0;
	const pd = (parts.results ?? []).find((r) => r.status === "draft")?.c ?? 0;
	const text =
		"📊 الإحصائيات\n\n" +
		`👥 الطلبة: ${students?.c ?? 0}\n` +
		`🎬 الفيديوهات: ${vids?.c ?? 0}\n` +
		`📄 الملفات: ${files?.c ?? 0}\n` +
		`🧩 الأجزاء: ${pl} لايف · ${pd} مسودة\n` +
		`🌙 ملفات ليلة الامتحان المنشورة: ${allrev?.c ?? 0}\n` +
		`▶️ المشاهدات: ${views?.c ?? 0}`;
	await show(env, chatId, messageId, text, kb([[{ text: "⬅️ رجوع", callback_data: "ap:menu" }]]));
}

async function showAdminMembers(env: Env, chatId: number, messageId: number | undefined, page: number): Promise<void> {
	const db = env.DB;
	const perPage = 10;
	const total =
		(
			await db.prepare("SELECT COUNT(*) AS c FROM students WHERE deleted_at IS NULL").first<{ c: number }>()
		)?.c ?? 0;
	const pageCount = Math.max(1, Math.ceil(total / perPage));
	const safe = Math.min(Math.max(1, page), pageCount);
	const rows = await db
		.prepare("SELECT tg_id, name FROM students WHERE deleted_at IS NULL ORDER BY id LIMIT ? OFFSET ?")
		.bind(perPage, (safe - 1) * perPage)
		.all<{ tg_id: number; name: string | null }>();
	const kbRows: KbButton[][] = (rows.results ?? []).map((r) => [
		{ text: `${(r.name ?? "بدون اسم").slice(0, 30)} — ${r.tg_id}`, callback_data: `ap:u:${r.tg_id}` },
	]);
	const nav: KbButton[] = [];
	if (safe > 1) nav.push({ text: "⏮️ السابق", callback_data: `ap:m:${safe - 1}` });
	if (safe < pageCount) nav.push({ text: "التالي ⏭️", callback_data: `ap:m:${safe + 1}` });
	if (nav.length > 0) kbRows.push(nav);
	kbRows.push([{ text: "⬅️ رجوع", callback_data: "ap:menu" }]);
	await show(
		env,
		chatId,
		messageId,
		`👥 الأعضاء — ${total} طالب\n(صفحة ${safe} من ${pageCount})\n\nاختار طالب تشوف تفاصيله:`,
		kb(kbRows)
	);
}

async function showAdminStudent(env: Env, chatId: number, messageId: number | undefined, tgId: number): Promise<void> {
	const db = env.DB;
	const s = await db
		.prepare(
			`SELECT s.name, s.created_at, s.last_seen, s.blocked_at, p.subject_code AS last_code, p.part_no AS last_part, p.status AS last_status
			 FROM students s
			 LEFT JOIN parts p ON p.id = s.last_part_id
			 WHERE s.tg_id = ?`
		)
		.bind(tgId)
		.first<{
			name: string | null;
			created_at: string;
			last_seen: string | null;
			blocked_at: string | null;
			last_code: string | null;
			last_part: number | null;
			last_status: string | null;
		}>();
	if (!s) {
		await show(env, chatId, messageId, "مفيش طالب بالرقم ده.", kb([[{ text: "⬅️ رجوع", callback_data: "ap:m:1" }]]));
		return;
	}
	const sid = await db.prepare("SELECT id FROM students WHERE tg_id = ?").bind(tgId).first<{ id: number }>();
	const opens = sid
		? await db
				.prepare("SELECT COUNT(*) AS c FROM watch_events WHERE student_id = ? AND event = 'delivered'")
				.bind(sid.id)
				.first<{ c: number }>()
		: null;
	const lastOpened =
		s.last_code && s.last_part
			? `جزء ${s.last_part} من ${s.last_code} (${s.last_status === "live" ? "لايف" : "مسودة"})`
			: "لسه مفتحش حاجة";
	const dt = (v: string | null): string => (v ?? "—").slice(0, 16).replace("T", " ");
	const text =
		`👤 ${s.name ?? "بدون اسم"} — ${tgId}\n\n` +
		`📅 مسجل: ${dt(s.created_at)}\n` +
		`👀 آخر ظهور: ${dt(s.last_seen)}\n` +
		`📚 آخر حاجة فتحها: ${lastOpened}\n` +
		`🎬 فيديوهات فتحها: ${opens?.c ?? 0}` +
		(s.blocked_at ? "\n🚫 عامل بلوك للبوت" : "");
	await show(
		env,
		chatId,
		messageId,
		text,
		kb([
			[{ text: "🗑️ حذف بياناته", callback_data: `ap:ud:${tgId}`, style: "danger" }],
			[{ text: "⬅️ رجوع", callback_data: "ap:m:1" }],
		])
	);
}

// ---------------------------------------------------------------------------
// /stats — الخمسة أرقام + رقم التنبيهات، من غير SQL يدوي
// ---------------------------------------------------------------------------

async function sendStats(env: Env, chatId: number): Promise<void> {
	const db = env.DB;
	const [registered, opened, finished, continued, feedback, waiting] = await Promise.all([
		db.prepare("SELECT COUNT(*) AS c FROM students WHERE deleted_at IS NULL").first<{ c: number }>(),
		db.prepare("SELECT COUNT(DISTINCT student_id) AS c FROM watch_events WHERE event = 'delivered'").first<{ c: number }>(),
		db.prepare("SELECT COUNT(DISTINCT student_id) AS c FROM watch_events WHERE event = 'part_done'").first<{ c: number }>(),
		db
			.prepare(
				`SELECT COUNT(DISTINCT w1.student_id) AS c
				 FROM watch_events w1
				 JOIN parts p1 ON p1.id = w1.part_id
				 JOIN parts p2 ON p2.subject_code = p1.subject_code AND p2.part_no = p1.part_no + 1
				 JOIN watch_events w2 ON w2.student_id = w1.student_id AND w2.part_id = p2.id AND w2.event = 'delivered'
				 WHERE w1.event = 'part_done'`
			)
			.first<{ c: number }>(),
		db
			.prepare(
				`SELECT COUNT(*) AS total, SUM(CASE WHEN answer = 'ok' THEN 1 ELSE 0 END) AS ok
				 FROM feedback`
			)
			.first<{ total: number; ok: number | null }>(),
		db
			.prepare(
				`SELECT COUNT(DISTINCT w.student_id) AS c
				 FROM watch_events w
				 JOIN parts p ON p.id = w.part_id
				 WHERE w.event = 'notify' AND p.status != 'live'`
			)
			.first<{ c: number }>(),
	]);
	const total = feedback?.total ?? 0;
	const okCount = feedback?.ok ?? 0;
	const percent = total > 0 ? Math.round((okCount / total) * 100) : 0;
	const text =
		"📊 الإحصائيات\n" +
		`طلاب مسجلين: ${registered?.c ?? 0}\n` +
		`فتحوا جزء (خدوا فيديو): ${opened?.c ?? 0}\n` +
		`خلّصوا جزء: ${finished?.c ?? 0}\n` +
		`خلّصوا جزء وكمّلوا اللي بعده: ${continued?.c ?? 0}\n` +
		`نسبة "فهمت": ${percent}% (من ${total} إجابة)\n` +
		`مسجلين تنبيه لأجزاء لسه مانزلتش: ${waiting?.c ?? 0}`;
	await tg(env, "sendMessage", { chat_id: chatId, text });
}

// ---------------------------------------------------------------------------
// /export — CSV جوه الـ Worker وبعدها sendDocument
// ---------------------------------------------------------------------------

async function exportStudentsCsv(env: Env, chatId: number): Promise<void> {
	const rows = await env.DB
		.prepare(
			`SELECT name, current_subject, current_part, last_seen, deleted_at, blocked_at
			 FROM students ORDER BY id`
		)
		.all<{
			name: string | null;
			current_subject: string | null;
			current_part: number | null;
			last_seen: string | null;
			deleted_at: string | null;
			blocked_at: string | null;
		}>();
	const csv = toCsv(
		["الاسم", "المادة", "الجزء", "آخر نشاط", "حالة الحساب"],
		(rows.results ?? []).map((r) => [
			r.name ?? "",
			r.current_subject ?? "",
			r.current_part ?? "",
			r.last_seen ?? "",
			r.blocked_at ? "محظور" : r.deleted_at ? "محذوف" : "نشط",
		])
	);
	await sendCsv(env, chatId, "students.csv", csv);
}

async function exportEventsCsv(env: Env, chatId: number): Promise<void> {
	// لو الحركات كتير، بنقسم على صفحات 5,000 صف ونبعت كل صفحة ملف لوحدها
	const pageSize = 5000;
	const maxPages = 50; // 250,000 صف كحد أقصى للعملية الواحدة
	let sent = 0;
	for (let page = 0; page < maxPages; page++) {
		const rows = await env.DB
			.prepare(
				`SELECT w.ts, s.tg_id, s.name, w.event, p.subject_code, p.part_no, v.idx AS video_idx
				 FROM watch_events w
				 LEFT JOIN students s ON s.id = w.student_id
				 LEFT JOIN parts p ON p.id = w.part_id
				 LEFT JOIN videos v ON v.id = w.video_id AND w.event = 'delivered'
				 ORDER BY w.id
				 LIMIT ? OFFSET ?`
			)
			.bind(pageSize, page * pageSize)
			.all<{
				ts: string;
				tg_id: number | null;
				name: string | null;
				event: string;
				subject_code: string | null;
				part_no: number | null;
				video_idx: number | null;
			}>();
		const results = rows.results ?? [];
		if (results.length === 0) break;
		const csv = toCsv(
			["الوقت", "tg_id", "الاسم", "الحركة", "المادة", "الجزء", "الفيديو"],
			results.map((r) => [r.ts, r.tg_id ?? "", r.name ?? "", r.event, r.subject_code ?? "", r.part_no ?? "", r.video_idx ?? ""])
		);
		await sendCsv(env, chatId, `events-${page + 1}.csv`, csv);
		sent += results.length;
		if (results.length < pageSize) break;
	}
	if (sent === 0) {
		await tg(env, "sendMessage", { chat_id: chatId, text: "مفيش حركات مسجلة لسه." });
	}
}

async function sendCsv(env: Env, chatId: number, filename: string, csv: string): Promise<void> {
	const form = new FormData();
	form.append("chat_id", String(chatId));
	form.append("document", new Blob([csv], { type: "text/csv" }), filename);
	const sent = await tgUpload(env, "sendDocument", form);
	if (!sent.ok && sent.error_code === 403) {
		await markBlocked(env.DB, chatId);
	}
}

// ---------------------------------------------------------------------------
// التنبيهات — دفعات 25 رسالة في الثانية، واللي عمل بلوك بنسجله ونسيبه
// ---------------------------------------------------------------------------

async function notifyStudents(env: Env, code: string, partNo: number, tgIds: number[]): Promise<void> {
	const db = env.DB;
	const sub = await db.prepare("SELECT title FROM subjects WHERE code = ?").bind(code).first<{ title: string }>();
	const subject = sub?.title ? ` من ${sub.title}` : "";
	const text = `نزل الجزء ${partNo}${subject} 🎉\nافتح البوت وشوفه.`;
	const markup = kb([[{ text: "افتح الجزء", callback_data: `part:${code}:${partNo}` }]]);
	for (let i = 0; i < tgIds.length; i += 25) {
		const batch = tgIds.slice(i, i + 25);
		await Promise.all(
			batch.map(async (id) => {
				const res = await tg(env, "sendMessage", { chat_id: id, text, reply_markup: markup });
				if (!res.ok && res.error_code === 403) {
					await markBlocked(db, id);
				}
			})
		);
		if (i + 25 < tgIds.length) await sleep(1100);
	}
}

// ---------------------------------------------------------------------------
// channel_post — الفيديوهات والـ PDF بتدخل مرة واحدة من القناة الخاصة
// ---------------------------------------------------------------------------

async function handleChannelPost(env: Env, post: TgMessage): Promise<void> {
	// معالج الرفع بيشتغل على قناة UniMate Data بس — أي قناة تانية بتتجاهل تمامًا من غير أي رد
	// (الرقم من Worker secret: wrangler secret put DATA_CHANNEL_ID — مش مكتوب في أي ملف في الريبو)
	const dataChannelId = Number(env.DATA_CHANNEL_ID ?? "");
	if (Number.isNaN(dataChannelId) || post.chat.id !== dataChannelId) return;
	// حماية إضافية: قناة البوت العامة ممنوعة نهائيًا حتى لو الإعدادات اتلخبطت
	if (post.chat.username === "UniMate_Channel") return;

	const chatId = post.chat.id;
	const cap = (post.caption ?? post.text ?? "").trim();
	const fail = async (t: string): Promise<void> => {
		await tg(env, "sendMessage", { chat_id: chatId, text: `⚠️ ${t}` });
	};

	// ملف على مستوى المادة كلها: disc-all-review (ليلة الامتحان) — ملف واحد لكل مادة بمفتاحه
	const mAll = /^([a-z0-9_]+)-all-([a-z]{1,20})$/i.exec(cap);
	if (mAll) {
		const code = mAll[1].toLowerCase();
		const key = mAll[2].toLowerCase();
		const sub = await env.DB.prepare("SELECT code FROM subjects WHERE code = ?").bind(code).first<{ code: string }>();
		if (!sub) {
			await fail(`مفيش مادة مسجلة باسم ${code}. ضيفها الأول وأعد الرفع.`);
			return;
		}
		const fileId = post.video?.file_id ?? post.document?.file_id;
		const fileUniqueId = post.video?.file_unique_id ?? post.document?.file_unique_id;
		if (!fileId || !fileUniqueId) {
			await fail("الرسالة دي مفيهاش مرفق فيديو أو PDF.");
			return;
		}
		const existingSub = await env.DB
			.prepare("SELECT id FROM subject_files WHERE subject_code = ? AND file_key = ?")
			.bind(code, key)
			.first<{ id: number }>();
		const time = new Date().toISOString().slice(11, 16);
		if (existingSub) {
			await env.DB
				.prepare("UPDATE subject_files SET file_id = ?, file_unique_id = ? WHERE id = ?")
				.bind(fileId, fileUniqueId, existingSub.id)
				.run();
			await tg(env, "sendMessage", { chat_id: chatId, text: `saved ${cap} · ${time} (اتحدّث الـ file_id)` });
			return;
		}
		await env.DB
			.prepare(
				`INSERT INTO subject_files (subject_code, file_key, file_id, file_unique_id, status)
				 VALUES (?, ?, ?, ?, 'draft')
				 ON CONFLICT(subject_code, file_key) DO NOTHING`
			)
			.bind(code, key, fileId, fileUniqueId)
			.run();
		await tg(env, "sendMessage", { chat_id: chatId, text: `saved ${cap} · ${time}` });
		return;
	}

	// المفتاح في الكابشن:
	//   فيديو: disc-1-03 (رقم)
	//   ملف:   disc-1-pdf / disc-1-rev / أي كلمة إنجليزي قصيرة (مفتاح الملف)
	const m = /^([a-z0-9_]+)-(\d+)-([a-z]{1,20}|\d{1,2})$/i.exec(cap);
	if (!m) {
		await fail("الكابشن مش مفهوم. اكتبه بالشكل disc-1-03 (فيديو) أو disc-1-pdf / disc-1-rev (ملف).");
		return;
	}
	const code = m[1].toLowerCase();
	const partNo = Number(m[2]);
	const typeToken = m[3].toLowerCase();
	const isVideo = /^\d{1,2}$/.test(typeToken);
	const idx = isVideo ? Number(typeToken) : 0;
	const fileKey = isVideo ? null : typeToken;
	if (isVideo && idx === 0) {
		await fail("رقم الفيديو لازم يبدأ من 1.");
		return;
	}
	const part = await env.DB
		.prepare("SELECT id FROM parts WHERE subject_code = ? AND part_no = ?")
		.bind(code, partNo)
		.first<{ id: number }>();
	if (!part) {
		await fail(`مفيش جزء مسجل باسم ${code}-${partNo} في الداتا. ضيفه الأول وأعد الرفع.`);
		return;
	}
	const fileId = post.video?.file_id ?? post.document?.file_id;
	const fileUniqueId = post.video?.file_unique_id ?? post.document?.file_unique_id;
	if (!fileId || !fileUniqueId) {
		await fail("الرسالة دي مفيهاش مرفق فيديو أو PDF.");
		return;
	}
	const duration = post.video?.duration ?? null;

	// ملف جزء: بيتخزن في part_files تحت مفتاحه — نفس الكود بيتحدّث مكانه، مش صف جديد
	if (fileKey) {
		const existingFile = await env.DB
			.prepare("SELECT id FROM part_files WHERE part_id = ? AND file_key = ?")
			.bind(part.id, fileKey)
			.first<{ id: number }>();
		const time = new Date().toISOString().slice(11, 16);
		if (existingFile) {
			await env.DB
				.prepare("UPDATE part_files SET file_id = ?, file_unique_id = ? WHERE id = ?")
				.bind(fileId, fileUniqueId, existingFile.id)
				.run();
			await tg(env, "sendMessage", { chat_id: chatId, text: `saved ${cap} · ${time} (اتحدّث الـ file_id)` });
			return;
		}
		await env.DB
			.prepare(
				`INSERT INTO part_files (part_id, file_key, file_id, file_unique_id, status)
				 VALUES (?, ?, ?, ?, 'draft')
				 ON CONFLICT(part_id, file_key) DO NOTHING`
			)
			.bind(part.id, fileKey, fileId, fileUniqueId)
			.run();
		await tg(env, "sendMessage", { chat_id: chatId, text: `saved ${cap} · ${time}` });
		return;
	}

	// لو نفس الملف (file_unique_id) مسجل قبل كده — الـ file_id بيتبدل مع كل توكن فبنحدثه،
	// لكن ممنوع ننقل الصف بين الأماكن بصمت — لو الكابشن بيشاور على مكان مختلف بنرد بخطأ واضح
	const existing = await env.DB
		.prepare("SELECT id, part_id, idx FROM videos WHERE file_unique_id = ?")
		.bind(fileUniqueId)
		.first<{ id: number; part_id: number; idx: number }>();
	if (existing) {
		if (existing.part_id === part.id && existing.idx === idx) {
			await env.DB
				.prepare("UPDATE videos SET file_id = ?, duration = ? WHERE id = ?")
				.bind(fileId, duration, existing.id)
				.run();
			const time = new Date().toISOString().slice(11, 16);
			await tg(env, "sendMessage", { chat_id: chatId, text: `saved ${cap} · ${time} (اتحدّث الـ file_id)` });
		} else {
			await fail(
				`نفس الملف ده مسجل بالفعل كفيديو رقم ${existing.idx} في الجزء ده. ` +
					"مش هننقله تلقائي — لو الكابشن كان غلط، امسح الصف القديم من الداتا وأعد الرفع بالكابشن الصح."
			);
		}
		return;
	}
	const inserted = await env.DB
		.prepare(
			`INSERT INTO videos (part_id, idx, title, file_id, file_unique_id, duration, status)
			 VALUES (?, ?, ?, ?, ?, ?, 'draft')
			 ON CONFLICT(part_id, idx) DO NOTHING`
		)
		.bind(part.id, idx, null, fileId, fileUniqueId, duration)
		.run();
	if ((inserted.meta?.changes ?? 0) === 0) {
		await fail(`الرقم ${idx} في الجزء ده مستخدم بملف تاني. اتأكد من الكابشن أو امسح الصف القديم.`);
		return;
	}
	const time = new Date().toISOString().slice(11, 16);
	await tg(env, "sendMessage", { chat_id: chatId, text: `saved ${cap} · ${time}` });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function handleUpdate(env: Env, update: TgUpdate, ctx: ExecutionContext): Promise<void> {
	try {
		if (update.channel_post) {
			await handleChannelPost(env, update.channel_post);
			return;
		}
		if (update.callback_query) {
			await handleCallback(env, update.callback_query, ctx);
			return;
		}
		if (update.message && update.message.chat.type === "private") {
			await handleMessage(env, update.message, ctx);
		}
		// باقي التحديثات (edited_message وغيرها) بنرد 200 ونسيبها
	} catch (err) {
		console.error("update failed:", err);
		await logError(
			env.DB,
			"handleUpdate",
			null,
			err instanceof Error ? `${err.message} | ${err.stack ?? ""}` : String(err)
		);
	}
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === "GET") {
			return new Response("UniMate bot is running");
		}
		if (request.method !== "POST") {
			return new Response("Method not allowed", { status: 405 });
		}
		// سر الويب هوك: أي request من غير التوكُن الصح بيرفض فورًا
		if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
			return new Response("Forbidden", { status: 403 });
		}
		const update = await request.json<TgUpdate>();
		ctx.waitUntil(handleUpdate(env, update, ctx));
		return new Response("ok");
	},
} satisfies ExportedHandler<Env>;
