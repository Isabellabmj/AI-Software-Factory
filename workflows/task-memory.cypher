CREATE CONSTRAINT task_issue IF NOT EXISTS FOR (t:Task) REQUIRE t.issueNumber IS UNIQUE;
CREATE CONSTRAINT file_path IF NOT EXISTS FOR (f:File) REQUIRE f.path IS UNIQUE;
CREATE CONSTRAINT task_question IF NOT EXISTS FOR (q:Question) REQUIRE (q.issueNumber, q.text) IS UNIQUE;
CREATE CONSTRAINT task_rejection IF NOT EXISTS FOR (r:Rejection) REQUIRE (r.issueNumber, r.reason) IS UNIQUE;
CREATE VECTOR INDEX task_embedding IF NOT EXISTS FOR (t:Task) ON (t.embedding)
OPTIONS {indexConfig: {`vector.dimensions`: 1536, `vector.similarity_function`: 'cosine'}};
CALL db.awaitIndexes(300);
