import os
import streamlit as st
from dotenv import load_dotenv

from rag_pipeline import (
    answer_question,
    chunk_pages,
    extract_pdf_pages,
    get_genai_client,
    get_mongo_collection,
    retrieve_relevant_chunks,
    store_chunks_in_atlas,
)

load_dotenv()

st.set_page_config(page_title="AI PDF Chat Bot", page_icon="📄", layout="wide")
st.title("📄 AI PDF Chat Bot")
st.caption("Upload PDFs, store vector embeddings in MongoDB Atlas, and ask questions with source citations.")

if "messages" not in st.session_state:
    st.session_state.messages = []

with st.sidebar:
    st.header("1. Upload & Index PDF")
    uploaded_files = st.file_uploader(
        "Choose PDF file(s)",
        type=["pdf"],
        accept_multiple_files=True,
    )

    chunk_size = st.slider("Chunk size (characters)", 300, 2000, 1000, step=100)
    chunk_overlap = st.slider("Chunk overlap (characters)", 0, 500, 200, step=50)
    top_k = st.slider("Top-K retrieved chunks", 1, 10, 5)

    if st.button("Process & Store in Atlas", type="primary", disabled=not uploaded_files):
        try:
            client = get_genai_client()
            collection = get_mongo_collection()

            total_inserted = 0
            for uploaded_file in uploaded_files:
                with st.status(f"Processing `{uploaded_file.name}`...", expanded=True) as status:
                    st.write("Extracting text from PDF...")
                    pages = extract_pdf_pages(uploaded_file.read(), uploaded_file.name)
                    if not pages:
                        st.warning(f"No extractable text found in {uploaded_file.name}.")
                        status.update(label=f"Skipped {uploaded_file.name} (no text)", state="error")
                        continue

                    st.write(f"Splitting {len(pages)} pages into chunks...")
                    chunks = chunk_pages(pages, chunk_size=chunk_size, chunk_overlap=chunk_overlap)

                    st.write(f"Generating embeddings & storing {len(chunks)} chunks in MongoDB Atlas...")
                    inserted = store_chunks_in_atlas(chunks, collection, client)
                    total_inserted += inserted

                    status.update(
                        label=f"Indexed {uploaded_file.name} ({inserted} chunks)",
                        state="complete",
                    )

            if total_inserted > 0:
                st.success(f"Done! Stored {total_inserted} vector chunks in MongoDB Atlas.")
        except Exception as e:
            st.error(f"Error: {e}")

    st.divider()
    source_filter = st.text_input(
        "Filter by PDF filename (optional)",
        placeholder="e.g., report.pdf",
    ).strip() or None

# Display chat history
for msg in st.session_state.messages:
    with st.chat_message(msg["role"]):
        st.markdown(msg["content"])
        if msg.get("sources"):
            with st.expander(f"📚 Sources ({len(msg['sources'])} chunks retrieved)"):
                for idx, src in enumerate(msg["sources"], start=1):
                    score = src.get("score")
                    score_str = f" | Score: `{score:.4f}`" if isinstance(score, (int, float)) else ""
                    st.markdown(f"**Source {idx}:** `{src['source']}` — Page **{src['page']}**{score_str}")
                    st.caption(src["text"])
                    if idx < len(msg["sources"]):
                        st.divider()

# Chat input
if query := st.chat_input("Ask a question about your PDFs..."):
    st.session_state.messages.append({"role": "user", "content": query})
    with st.chat_message("user"):
        st.markdown(query)

    with st.chat_message("assistant"):
        with st.spinner("Searching Atlas & generating answer..."):
            try:
                client = get_genai_client()
                collection = get_mongo_collection()
                index_name = os.getenv("MONGODB_VECTOR_INDEX", "vector_index")

                chunks = retrieve_relevant_chunks(
                    query=query,
                    collection=collection,
                    client=client,
                    index_name=index_name,
                    top_k=top_k,
                    source_filter=source_filter,
                )
                result = answer_question(query, chunks, client)
                answer = result["answer"]
                sources = result["sources"]

                st.markdown(answer)
                if sources:
                    with st.expander(f"📚 Sources ({len(sources)} chunks retrieved)"):
                        for idx, src in enumerate(sources, start=1):
                            score = src.get("score")
                            score_str = f" | Score: `{score:.4f}`" if isinstance(score, (int, float)) else ""
                            st.markdown(f"**Source {idx}:** `{src['source']}` — Page **{src['page']}**{score_str}")
                            st.caption(src["text"])
                            if idx < len(sources):
                                st.divider()

                st.session_state.messages.append({
                    "role": "assistant",
                    "content": answer,
                    "sources": sources,
                })
            except Exception as e:
                error_msg = f"Failed to answer question: {e}"
                st.error(error_msg)
                st.session_state.messages.append({"role": "assistant", "content": error_msg})
