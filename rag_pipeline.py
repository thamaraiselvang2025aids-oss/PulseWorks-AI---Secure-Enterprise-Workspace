import io
import os
from typing import Any

from google import genai
from google.genai import types
from pymongo import MongoClient
from pypdf import PdfReader

EMBEDDING_MODEL = "text-embedding-004"
CHAT_MODEL = "gemini-2.5-flash"


def get_genai_client() -> genai.Client:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise ValueError("GEMINI_API_KEY is not set in environment variables.")
    return genai.Client(api_key=api_key)


def get_mongo_collection():
    uri = os.getenv("MONGODB_URI")
    db_name = os.getenv("MONGODB_DB", "pdf_ai_db")
    collection_name = os.getenv("MONGODB_COLLECTION", "pdf_chunks")
    if not uri:
        raise ValueError("MONGODB_URI is not set in environment variables.")
    client = MongoClient(uri)
    return client[db_name][collection_name]


def extract_pdf_pages(file_bytes: bytes, filename: str) -> list[dict[str, Any]]:
    """Extract text from each page of a PDF."""
    reader = PdfReader(io.BytesIO(file_bytes))
    pages = []
    for page_num, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            pages.append({
                "source": filename,
                "page": page_num,
                "text": text,
            })
    return pages


def split_text_into_chunks(
    text: str,
    chunk_size: int = 1000,
    chunk_overlap: int = 200,
) -> list[str]:
    """Split text into overlapping character chunks, preferring sentence/word boundaries."""
    if len(text) <= chunk_size:
        return [text]

    chunks = []
    start = 0
    while start < len(text):
        end = start + chunk_size
        if end < len(text):
            # Try to break at a newline or space near the end
            split_pos = text.rfind("\n", start, end)
            if split_pos == -1 or split_pos <= start + chunk_size // 2:
                split_pos = text.rfind(" ", start, end)
            if split_pos != -1 and split_pos > start + chunk_size // 2:
                end = split_pos + 1

        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)

        if end >= len(text):
            break
        start = max(end - chunk_overlap, start + 1)

    return chunks


def chunk_pages(
    pages: list[dict[str, Any]],
    chunk_size: int = 1000,
    chunk_overlap: int = 200,
) -> list[dict[str, Any]]:
    """Split extracted PDF pages into chunks with metadata."""
    all_chunks = []
    chunk_idx = 0
    for page_data in pages:
        for piece in split_text_into_chunks(page_data["text"], chunk_size, chunk_overlap):
            all_chunks.append({
                "source": page_data["source"],
                "page": page_data["page"],
                "chunk_index": chunk_idx,
                "text": piece,
            })
            chunk_idx += 1
    return all_chunks


def generate_embedding(text: str, client: genai.Client) -> list[float]:
    """Generate a 768-dimensional embedding vector using Gemini."""
    response = client.models.embed_content(
        model=EMBEDDING_MODEL,
        contents=text,
    )
    return response.embeddings[0].values


def store_chunks_in_atlas(
    chunks: list[dict[str, Any]],
    collection,
    client: genai.Client,
) -> int:
    """Generate embeddings for chunks and insert them into MongoDB Atlas."""
    if not chunks:
        return 0

    documents = []
    for chunk in chunks:
        embedding = generate_embedding(chunk["text"], client)
        documents.append({
            "source": chunk["source"],
            "page": chunk["page"],
            "chunk_index": chunk["chunk_index"],
            "text": chunk["text"],
            "embedding": embedding,
        })

    result = collection.insert_many(documents)
    return len(result.inserted_ids)


def retrieve_relevant_chunks(
    query: str,
    collection,
    client: genai.Client,
    index_name: str = "vector_index",
    top_k: int = 5,
    source_filter: str | None = None,
) -> list[dict[str, Any]]:
    """Embed the user query and run MongoDB Atlas $vectorSearch."""
    query_embedding = generate_embedding(query, client)

    vector_search_stage: dict[str, Any] = {
        "index": index_name,
        "path": "embedding",
        "queryVector": query_embedding,
        "numCandidates": top_k * 10,
        "limit": top_k,
    }
    if source_filter:
        vector_search_stage["filter"] = {"source": source_filter}

    pipeline = [
        {"$vectorSearch": vector_search_stage},
        {
            "$project": {
                "_id": 0,
                "source": 1,
                "page": 1,
                "chunk_index": 1,
                "text": 1,
                "score": {"$meta": "vectorSearchScore"},
            }
        },
    ]

    return list(collection.aggregate(pipeline))


def answer_question(
    query: str,
    chunks: list[dict[str, Any]],
    client: genai.Client,
) -> dict[str, Any]:
    """Send retrieved chunks and question to Gemini and return answer + sources."""
    if not chunks:
        return {
            "answer": "I could not find any relevant information in the uploaded PDFs to answer your question.",
            "sources": [],
        }

    context_blocks = []
    for i, chunk in enumerate(chunks, start=1):
        context_blocks.append(
            f"[Source {i}: {chunk['source']}, Page {chunk['page']}]\n{chunk['text']}"
        )
    context_text = "\n\n---\n\n".join(context_blocks)

    system_instruction = (
        "You are a helpful AI PDF assistant. Answer the user's question using ONLY "
        "the provided PDF context. Cite sources inline like [Source 1] or (filename, Page X). "
        "If the context does not contain the answer, say so clearly."
    )

    prompt = f"Context:\n{context_text}\n\nQuestion: {query}"

    response = client.models.generate_content(
        model=CHAT_MODEL,
        contents=prompt,
        config=types.GenerateContentConfig(
            system_instruction=system_instruction,
            temperature=0.2,
        ),
    )

    return {
        "answer": response.text or "No response generated.",
        "sources": chunks,
    }
