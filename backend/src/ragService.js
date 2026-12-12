import { GoogleGenAI } from "@google/genai";
import { MongoClient } from "mongodb";
import pdfParse from "pdf-parse";

const EMBEDDING_MODEL = "text-embedding-004";
const CHAT_MODEL = "gemini-2.5-flash";

let mongoClient = null;

function getGenAI() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set in environment variables.");
  }
  return new GoogleGenAI({ apiKey });
}

export async function getCollection() {
  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB || "pdf_ai_db";
  const collectionName = process.env.MONGODB_COLLECTION || "pdf_chunks";
  if (!uri) {
    throw new Error("MONGODB_URI is not set in environment variables.");
  }
  if (!mongoClient) {
    mongoClient = new MongoClient(uri);
    await mongoClient.connect();
  }
  return mongoClient.db(dbName).collection(collectionName);
}

export async function extractPdfText(buffer) {
  const data = await pdfParse(buffer);
  return {
    text: (data.text || "").trim(),
    numPages: data.numpages || 1,
  };
}

export function splitIntoChunks(text, chunkSize = 1000, chunkOverlap = 200) {
  if (!text) return [];
  if (text.length <= chunkSize) return [text];

  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let end = start + chunkSize;
    if (end < text.length) {
      let splitPos = text.lastIndexOf("\n", end);
      if (splitPos <= start + Math.floor(chunkSize / 2)) {
        splitPos = text.lastIndexOf(" ", end);
      }
      if (splitPos > start + Math.floor(chunkSize / 2)) {
        end = splitPos + 1;
      }
    }

    const chunk = text.slice(start, end).trim();
    if (chunk) {
      chunks.push(chunk);
    }

    if (end >= text.length) break;
    start = Math.max(end - chunkOverlap, start + 1);
  }

  return chunks;
}

export async function generateEmbedding(text) {
  const ai = getGenAI();
  const response = await ai.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: text,
  });
  return response.embeddings[0].values;
}

export async function storeChunksInAtlas(chunks, filename) {
  if (!chunks.length) return 0;
  const collection = await getCollection();

  const documents = [];
  for (let i = 0; i < chunks.length; i++) {
    const embedding = await generateEmbedding(chunks[i]);
    documents.push({
      source: filename,
      chunkIndex: i,
      text: chunks[i],
      embedding,
      createdAt: new Date(),
    });
  }

  const result = await collection.insertMany(documents);
  return result.insertedCount;
}

export async function retrieveRelevantChunks(query, topK = 5, sourceFilter = null) {
  const collection = await getCollection();
  const indexName = process.env.MONGODB_VECTOR_INDEX || "vector_index";
  const queryVector = await generateEmbedding(query);

  const vectorSearchStage = {
    index: indexName,
    path: "embedding",
    queryVector,
    numCandidates: topK * 10,
    limit: topK,
  };

  if (sourceFilter) {
    vectorSearchStage.filter = { source: sourceFilter };
  }

  const pipeline = [
    { $vectorSearch: vectorSearchStage },
    {
      $project: {
        _id: 0,
        source: 1,
        chunkIndex: 1,
        text: 1,
        score: { $meta: "vectorSearchScore" },
      },
    },
  ];

  return collection.aggregate(pipeline).toArray();
}

export async function answerQuestion(query, chunks) {
  if (!chunks.length) {
    return {
      answer: "I could not find any relevant information in the uploaded PDFs to answer your question.",
      sources: [],
    };
  }

  const contextBlocks = chunks.map(
    (c, idx) => `[Source ${idx + 1}: ${c.source}, Chunk ${c.chunkIndex + 1}]\n${c.text}`
  );
  const contextText = contextBlocks.join("\n\n---\n\n");

  const ai = getGenAI();
  const response = await ai.models.generateContent({
    model: CHAT_MODEL,
    contents: `Context:\n${contextText}\n\nQuestion: ${query}`,
    config: {
      systemInstruction:
        "You are a helpful AI PDF assistant. Answer the user's question using ONLY the provided PDF context. Cite sources inline like [Source 1]. If the context does not contain the answer, say so clearly.",
      temperature: 0.2,
    },
  });

  return {
    answer: response.text || "No response generated.",
    sources: chunks,
  };
}
