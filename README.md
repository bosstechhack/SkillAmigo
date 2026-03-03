# 🚀 SkillAmigo

SkillAmigo is an AI-powered backend system that intelligently processes natural language queries and routes them to the correct backend actions such as gig search, user discovery, and booking workflows.

Unlike traditional filter-based platforms, SkillAmigo uses an LLM-driven agent to dynamically interpret user intent, generate structured database queries, and retrieve accurate results using hybrid semantic search.

---

## 🧠 Key Features

### 🔹 1. Agentic Backend Architecture
- Built using **LangChain + FastAPI**
- Dynamically selects tools based on user intent
- No hardcoded routing logic
- Implements structured tool-calling and function-based execution

### 🔹 2. Natural Language to SQL
- Converts user queries into SQL dynamically
- Schema-aware query generation
- Executes structured queries on PostgreSQL (Neon)
- Validates and handles query errors gracefully

Example:

User Input:
> "Find React developers in Bangalore under ₹2000"

Generated SQL:
```sql
SELECT * FROM gigs 
WHERE skill = 'React' 
AND location = 'Bangalore' 
AND price <= 2000;
```

---

### 🔹 3. Hybrid RAG (Retrieval-Augmented Generation)
- Pinecone vector similarity search
- Combined with relational filters (PostgreSQL)
- Improves retrieval accuracy and relevance
- Enables semantic search over skills and gig data

---

### 🔹 4. Scalable REST API Design
- Modular FastAPI architecture
- Async endpoints
- Structured error handling
- Pydantic-based request validation

---

### 🔹 5. Testing & Validation
- Unit tests written using **Pytest**
- Validated API endpoints
- Tested agent routing logic
- Ensured reliable tool execution

---

## 🏗️ System Architecture

```
User
  ↓
FastAPI Endpoint
  ↓
LLM Agent (LangChain)
  ↓
Tool Selection
  ↓
PostgreSQL / Pinecone
  ↓
Structured Response
```

---

## ⚙️ Tech Stack

### Backend
- Python
- FastAPI
- LangChain

### Database
- Neon (PostgreSQL)
- Pinecone (Vector Database)

### Testing
- Pytest

### Concepts Implemented
- Agent Orchestration
- Tool Calling
- Dynamic SQL Generation
- Hybrid Retrieval (Vector + Relational)
- RESTful API Design

---

## 🚀 How It Works

1. User submits a natural language query.
2. The LLM agent interprets intent.
3. Agent selects appropriate tool:
   - Gig Search
   - User Discovery
   - Booking
4. SQL is dynamically generated.
5. Hybrid retrieval improves semantic accuracy.
6. Clean, structured results returned to user.

---

## 🧩 Engineering Challenges Solved

- Prevented invalid SQL generation using schema constraints.
- Reduced hallucinations via structured prompting.
- Improved search precision using hybrid vector + relational filtering.
- Added fallback mechanisms for failed tool execution.

---

## 📦 Installation

```bash
git clone https://github.com/yourusername/SkillAmigo.git
cd SkillAmigo
pip install -r requirements.txt
uvicorn main:app --reload
```

---

## 🧪 Running Tests

```bash
pytest
```

---

## 📌 Future Improvements

- Add authentication & user management
- Multi-tenant SaaS architecture
- Caching layer (Redis)
- Deployment on AWS/GCP
- Role-based access control

---

## 👨‍💻 Author

Sachin Giri  
B.Tech CSE (AI & Data Science)  
IIIT Kottayam  

---

## ⭐ If you like this project, consider giving it a star!
