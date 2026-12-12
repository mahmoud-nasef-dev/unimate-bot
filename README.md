# UniMate — Telegram Final-Revision Bot for FCAI Students

**Live bot:** [@UniMateMNUBot](https://t.me/UniMateMNUBot) · **Announcements:** [@UniMate_Channel](https://t.me/UniMate_Channel)

UniMate is a live Telegram bot that gives first-year students at the Faculty of Computers and Artificial Intelligence, Menoufia National University, a complete final-revision library for all 9 of their subjects — short, simplified explanation videos and review files, organized subject → part → video, ready before exams instead of scattered across chats and drives.

It launched to real students in December 2026 and reached **100+ users on its first night**, with the force-subscribe gate, menus, and video delivery all working without complaints.

> بوت تليجرام شغال فعليًا بيجمع مراجعات كل مواد سنة أولى حاسبات وذكاء اصطناعي — جامعة المنوفية الأهلية — في مكان واحد: فيديوهات شرح مبسطة وملفات مراجعة مرتبة بالمادة والجزء، ووصل لأكتر من 100 مستخدم في أول ليلة.

## What it does

- **9 subjects, one menu** — Discrete Structures, Electronics, Introduction to Computers & Structured Programming, Math 1, Math 0, Quality, Technical Writing, Project Management, and Creative Thinking, each split into parts with a short description of what the part covers.
- **Pre-stocked revision library** — the bot generates nothing on the fly. Every video and file is prepared, reviewed, and uploaded by the admins beforehand, so what a student opens is exactly what was checked.
- **Exam-night file** — each subject can carry a "🌙 ليلة الامتحان" file with only the most important ideas and laws for the night before the exam.
- **Resume where you left off** — "▶️ كمّل من حيث وقفت" takes the student straight back to their last position.
- **Content protection** — videos and PDFs are sent with Telegram's `protect_content`, so they can't be forwarded or saved out of the bot.
- **Force-subscribe gate** — students join the announcements channel once; membership is verified via `getChatMember` and remembered, so they're never asked again.
- **Full admin panel** — `/admin` gives stats, member management, publish-part / publish-all, delete video / file / whole-part videos, exam-night file management, release dates, CSV export, and backup — with owner-only actions locked to the owner and admin actions re-checked on every tap.

## How it works

```
Student ──▶ Telegram ──▶ Cloudflare Worker (TypeScript) ──▶ D1 database
                              │
                              └──▶ sends media by file_id from a private data channel
```

- **One Cloudflare Worker** handles the Telegram webhook: menus, callbacks, the admin panel, and media delivery.
- **Cloudflare D1** stores students, subjects, parts, videos, files, and progress — no phone numbers are collected.
- **Media lives in a private Telegram channel** and is delivered by `file_id`, so Telegram serves the files and the Worker only sends a lightweight instruction. That keeps the bot comfortably inside Cloudflare's free tier even for a full cohort on exam night.
- **Uploads are caption-driven**: admins post a video to the data channel with a caption like `elec-2-01` (subject-part-index), and it lands in the database as a draft until published. The bot ignores posts in any other channel, including the public announcements channel.

## Tech stack

- TypeScript on Cloudflare Workers
- Cloudflare D1 (SQLite) with versioned migrations in `migrations/`
- Telegram Bot API (webhook, inline keyboards, `protect_content`)
- Wrangler for deploys and database migrations

## Running your own copy

```powershell
npm install
npx wrangler d1 execute bot-db --remote --file=./schema.sql
# then run each file in migrations/ in order
npx wrangler secret put DATA_CHANNEL_ID   # private channel that stores the media
npx wrangler deploy
```

Bot tokens and other secrets are stored as Cloudflare Worker secrets — never in this repo. Database backups are git-ignored for the same reason: they contain student data.

## Team

Built and run by **Mahmoud Nasef** ([@mahmoud-nasef-dev](https://github.com/mahmoud-nasef-dev)) with **Mohamed Alaa** as co-admin — content preparation, review, uploads, and support are all done by the two of us.
