# لُبّ

Arabic study dashboard. Groq handles PDF text summaries, practice questions, and contextual follow-up questions on result pages.

## Local setup

Set `GROQ_API_KEY` in `.env` using a Groq API key. The local server reads the ignored `.env` file. Do not commit it.

Run locally with `node local-server.js`. For Vercel, configure `GROQ_API_KEY` in Project Settings ? Environment Variables and redeploy. `GROQ_MODEL` is optional; the default is `openai/gpt-oss-120b`. PDF upload is limited to 3 MB and extracts selectable text on the server before sending it to Groq.

