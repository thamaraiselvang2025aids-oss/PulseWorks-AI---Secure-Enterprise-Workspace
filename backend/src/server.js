import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import multer from "multer";
import {
  answerQuestion,
  extractPdfText,
  retrieveRelevantChunks,
  splitIntoChunks,
  storeChunksInAtlas,
} from "./ragService.js";

dotenv.config();

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.post("/api/upload", upload.single("pdf"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No PDF file uploaded." });
    }

    const chunkSize = Number(req.body.chunkSize) || 1000;
    const chunkOverlap = Number(req.body.chunkOverlap) || 200;

    const { text, numPages } = await extractPdfText(req.file.buffer);
    if (!text) {
      return res.status(400).json({ error: "No extractable text found in PDF." });
    }

    const chunks = splitIntoChunks(text, chunkSize, chunkOverlap);
    const insertedCount = await storeChunksInAtlas(chunks, req.file.originalname);

    res.json({
      filename: req.file.originalname,
      numPages,
      chunksCreated: chunks.length,
      insertedCount,
    });
  } catch (err) {
    console.error("Upload error:", err);
    res.status(500).json({ error: err.message || "Failed to process PDF." });
  }
});

app.post("/api/chat", async (req, res) => {
  try {
    const { question, topK = 5, sourceFilter = null } = req.body;
    if (!question || !question.trim()) {
      return res.status(400).json({ error: "Question is required." });
    }

    const chunks = await retrieveRelevantChunks(question.trim(), Number(topK), sourceFilter);
    const result = await answerQuestion(question.trim(), chunks);

    res.json(result);
  } catch (err) {
    console.error("Chat error:", err);
    res.status(500).json({ error: err.message || "Failed to answer question." });
  }
});

app.listen(PORT, () => {
  console.log(`PDF AI backend running on http://localhost:${PORT}`);
});
