const https = require("node:https");
require("@napi-rs/canvas");
const { PDFParse } = require("pdf-parse");

const MAX_PDF_BASE64_LENGTH = 4_000_000;
const MAX_MESSAGES = 10;

function callGroq(messages, maxTokens) {
  const apiKey = process.env.GROQ_API_KEY || process.env.API_KEY;
  if (!apiKey) throw new Error("GROQ_API_KEY is missing.");
  const body = JSON.stringify({
    model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
    messages,
    max_tokens: maxTokens,
  });

  return new Promise((resolve, reject) => {
    const request = https.request({
      hostname: "api.groq.com",
      path: "/openai/v1/chat/completions",
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    }, (response) => {
      let responseBody = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { responseBody += chunk; });
      response.on("end", () => {
        try {
          const data = JSON.parse(responseBody);
          resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, data });
        } catch (error) { reject(error); }
      });
    });
    request.setTimeout(50000, () => request.destroy(new Error("Groq request timed out.")));
    request.on("error", reject);
    request.end(body);
  });
}

async function extractPdfText(fileBase64) {
  const buffer = Buffer.from(fileBase64, "base64");
  if (buffer.length < 5 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("The uploaded file is not a valid PDF.");
  }
  const parser = new PDFParse({ data: buffer });
  try {
    const parsed = await parser.getText();
    return (parsed.text || "").trim();
  } finally {
    await parser.destroy();
  }
}

module.exports = async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed." });
  }

  const body = request.body || {};
  const { task } = body;

  if (task === "summary" || task === "quiz") {
    const { fileBase64, fileMimeType, fileName } = body;
    if (fileMimeType !== "application/pdf" || typeof fileBase64 !== "string" || !fileBase64 || fileBase64.length > MAX_PDF_BASE64_LENGTH) {
      return response.status(400).json({ error: "Upload a PDF file under 3 MB." });
    }

    try {
      const slideText = await extractPdfText(fileBase64);
      if (slideText.length < 40) {
        return response.status(422).json({ error: "No selectable text was found. This PDF may be scanned images; use a text-based PDF." });
      }

      const sourceText = slideText.slice(0, 60000);
      const arabicLetters = (sourceText.match(/[\u0600-\u06FF]/g) || []).length;
      const latinLetters = (sourceText.match(/[A-Za-z]/g) || []).length;
      const questionLanguage = arabicLetters > latinLetters ? "Arabic" : "English";
      const prompt = task === "summary"
        ? `Write a detailed and accurate study summary in English using only the slide text below. Use clean Markdown with clear headings, short paragraphs, and bullet lists; use tables only when they improve clarity and format them as valid Markdown tables. Include precise definitions, key concepts, relationships, and examples or equations when present. Preserve names, numbers, and formulas exactly. Keep important technical terms in English and include the original Arabic term in parentheses when it appears in the slides. Do not invent missing information. Finish with a concise recap. File: ${String(fileName || "slides.pdf").slice(0, 120)}\n\nSLIDE TEXT:\n${sourceText}`
        : `Create exactly 8 complete practice questions based only on the slide text below. The slide text primary language is ${questionLanguage}. Write every question, answer option, and answer-key entry in ${questionLanguage}; do not switch languages except for technical terms that appear in the source. Keep technical terms in their original language when appropriate. Include a useful mix of multiple-choice and short-answer questions. End each question with the correct question mark for its language. Put the answer key in a separate final section. Do not stop after headings.\n\nSLIDE TEXT:\n${sourceText}`;

      const result = await callGroq([
        { role: "system", content: "You are a careful study assistant. Follow the output language requested for the task and use only the provided slide text. If the source is unclear, say so instead of guessing." },
        { role: "user", content: prompt },
      ], task === "summary" ? 3500 : 3000);
      if (!result.ok) {
        console.error("Groq study generation error:", result.data.error?.message || result.status);
        return response.status(502).json({ error: "Groq could not process the slides. Check your Groq API key and try again." });
      }
      const reply = result.data.choices?.[0]?.message?.content?.trim();
      if (!reply) return response.status(502).json({ error: "Groq returned an empty result." });
      return response.status(200).json({ reply });
    } catch (error) {
      console.error("PDF or Groq processing failed:", error.message);
      const status = error.message.includes("not a valid PDF") ? 400 : 502;
      return response.status(status).json({ error: error.message || "Could not process the PDF." });
    }
  }

  if (task === "followup") {
    const { resultContent, messages } = body;
    if (typeof resultContent !== "string" || resultContent.length > 18000 || !Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
      return response.status(400).json({ error: "Invalid follow-up context or message history." });
    }
    const safeMessages = messages.filter((message) => message &&
      (message.role === "user" || message.role === "assistant") && typeof message.content === "string" &&
      message.content.trim() && message.content.length <= 2000);
    if (safeMessages.length !== messages.length || safeMessages[safeMessages.length - 1]?.role !== "user") {
      return response.status(400).json({ error: "Check your message and try again." });
    }
    try {
      const result = await callGroq([
        { role: "system", content: "You are a helpful study tutor. Reply in clear, concise Arabic using gender-neutral phrasing and clean Markdown (headings, short paragraphs, and lists when useful). Answer follow-up questions using the provided study result as your source. Explain English terms in Arabic and do not invent facts beyond the supplied result." },
        { role: "user", content: `Current study result:\n\n${resultContent}` },
        ...safeMessages,
      ], 900);
      if (!result.ok) {
        console.error("Groq follow-up error:", result.data.error?.message || result.status);
        return response.status(502).json({ error: "Groq could not answer right now. Check the API key and try again." });
      }
      const reply = result.data.choices?.[0]?.message?.content?.trim();
      if (!reply) return response.status(502).json({ error: "Groq returned an empty reply." });
      return response.status(200).json({ reply });
    } catch (error) {
      console.error("Groq follow-up failed:", error.message);
      return response.status(502).json({ error: "Could not connect to Groq. Try again." });
    }
  }

  return response.status(400).json({ error: "Unknown task." });
};


