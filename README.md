# micro-services

Small code snippets to handle life's recurring tasks — inbox management, document handling, data processing, and more. DIY-friendly, built for self-learners.

One idea runs through the email workflows: an inbox should work as a to-do list, not as storage. Each workflow labels the mail it handled and takes it out of the inbox, so what is left still needs you, ideally fewer than 40 threads. The [attachment organizer](projects/n8n/04_inbox-attachment-organizer) does this for invoices and receipts today; the rest of the mail is not there yet.

Projects are grouped by platform. Currently n8n workflows, with Python and JavaScript tools planned.

---

## [n8n](projects/n8n)

n8n workflow templates for document processing and AI-powered data extraction. These n8n automations connect LLMs to real tasks: batch processing spreadsheets, organizing email attachments, extracting structured data from messy text.

Built with n8n's visual workflow builder. Integrates Google Workspace (Gmail, Drive, Sheets, Calendar), Telegram and free-tier LLM APIs, plus Supabase for vector search (project 06). Most n8n workflows run entirely on free tiers.

Browse the [n8n projects →](projects/n8n)
