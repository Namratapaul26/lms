import { useEffect, useState } from "react";

// API base: allow overriding via Vite env var when deploying frontend separately (Vercel/Netlify)
const API_BASE =
  (import.meta && import.meta.env && import.meta.env.VITE_API_BASE) || "";
const API = (path, opts = {}) => {
  const token = localStorage.getItem("token");
  const headers = {
    "Content-Type": "application/json",
    ...(opts.headers || {}),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (opts.method === "POST") headers["Idempotency-Key"] = crypto.randomUUID();
  const base = API_BASE.replace(/\/$/, ""); // strip trailing slash
  return fetch(`${base}/api${path}`, { ...opts, headers }).then(async (r) => {
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw json;
    return json;
  });
};

function App() {
  const [user, setUser] = useState(null);
  const [view, setView] = useState("courses");
  const [courses, setCourses] = useState([]);
  const [currentCourse, setCurrentCourse] = useState(null);
  const [lessons, setLessons] = useState([]);
  const [currentLesson, setCurrentLesson] = useState(null); // { id, title, content, transcript, asset_path }
  const [progress, setProgress] = useState([]);
  const [showAuth, setShowAuth] = useState(false);
  const [enrolled, setEnrolled] = useState(false);
  const [courseProgress, setCourseProgress] = useState({
    completed: 0,
    total: 0,
  });

  // routing-related helpers will be declared below; initial setup happens after they exist

  function saveAuth(auth) {
    localStorage.setItem("token", auth.token);
    localStorage.setItem("user", JSON.stringify(auth.user));
    setUser(auth.user);
  }

  async function login(email, password) {
    const data = await API("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    saveAuth(data);
  }

  async function register(email, password) {
    await API("/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    await login(email, password);
  }

  async function loadCourses() {
    const res = await API("/courses");
    setCourses(res.items);
  }

  function navigate(path) {
    try {
      window.history.pushState({}, "", path);
    } catch (err) {
      console.warn("history.pushState failed", err);
    }
    // trigger handler
    const ev = new PopStateEvent("popstate");
    window.dispatchEvent(ev);
  }

  async function openCourse(course) {
    navigate(`/courses/${course.id}`);
  }

  async function openCourseById(courseId) {
    try {
      const res = await API(`/courses/${courseId}`);
      setCurrentCourse(res);
      const lessonsRes = await API(`/courses/${courseId}/lessons`);
      setLessons(lessonsRes.items);
      if (user) {
        try {
          const p = await API("/progress");
          const row = (p.items || []).find((x) => x.course_id === res.id);
          if (row) {
            setEnrolled(true);
            setCourseProgress({
              completed: Number(row.completed_lessons || 0),
              total: Number(row.total_lessons || 0),
            });
          } else {
            setEnrolled(false);
            setCourseProgress({
              completed: 0,
              total: lessonsRes.items?.length || 0,
            });
          }
        } catch {
          setEnrolled(false);
          setCourseProgress({
            completed: 0,
            total: lessonsRes.items?.length || 0,
          });
        }
      } else {
        setEnrolled(false);
        setCourseProgress({
          completed: 0,
          total: lessonsRes.items?.length || 0,
        });
      }
      setView("course");
      setCurrentLesson(null);
    } catch (err) {
      console.error("openCourseById error", err);
      alert("Course not found");
      navigate("/courses");
    }
  }

  async function enroll(courseId) {
    await API(`/courses/${courseId}/enroll`, { method: "POST" });
    setEnrolled(true);
    const p = await API("/progress");
    const row = (p.items || []).find((x) => x.course_id === courseId);
    if (row)
      setCourseProgress({
        completed: Number(row.completed_lessons || 0),
        total: Number(row.total_lessons || 0),
      });
  }

  async function complete(lessonId) {
    await API(`/learn/${lessonId}/complete`, { method: "POST" });
    // Update local completed flag
    setLessons((ls) =>
      ls.map((l) => (l.id === lessonId ? { ...l, completed: 1 } : l))
    );
    setCourseProgress((p) => ({
      ...p,
      completed: Math.min((p.completed || 0) + 1, p.total || 0),
    }));
  }

  async function openLessonById(lessonId) {
    try {
      const res = await API(`/learn/${lessonId}`);
      setCurrentLesson(res);
      // ensure course context is set
      if (res && res.course_id) {
        const course = await API(`/courses/${res.course_id}`);
        setCurrentCourse(course);
      }
      setView("lesson");
    } catch (e) {
      if (e && e.error && e.error.code === "UNAUTHORIZED") {
        setShowAuth(true);
      } else if (e && e.error && e.error.code === "FORBIDDEN") {
        alert(e.error.message || "Access denied");
        navigate("/courses");
      } else {
        alert("Lesson not found");
        navigate("/courses");
      }
    }
  }

  // Setup simple client-side routing AFTER helpers exist
  useEffect(() => {
    const stored = localStorage.getItem("user");
    if (stored) setUser(JSON.parse(stored));
    loadCourses();
    // Setup simple client-side routing
    function handleRouteChange() {
      const p = window.location.pathname || "/";
      if (p === "/" || p === "/courses") {
        setView("courses");
        setCurrentLesson(null);
        setCurrentCourse(null);
        loadCourses();
        return;
      }
      if (p.startsWith("/courses/")) {
        const id = Number(p.split("/")[2]) || null;
        if (id) openCourseById(id);
        return;
      }
      if (p.startsWith("/learn/")) {
        const id = Number(p.split("/")[2]) || null;
        if (id) openLessonById(id);
        return;
      }
      if (p === "/creator/dashboard") {
        setView("creator");
        return;
      }
      if (p === "/progress") {
        loadProgress();
        return;
      }
      if (p === "/admin") {
        setView("admin");
        return;
      }
    }
    handleRouteChange();
    window.onpopstate = handleRouteChange;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function issueCertificate(courseId) {
    if (!enrolled) return alert("Please enroll to request certificate");
    if ((courseProgress.completed || 0) < (courseProgress.total || 0)) {
      return alert("Complete all lessons to get the certificate");
    }
    const res = await API(`/courses/${courseId}/certificate`, {
      method: "POST",
    });
    alert(`Certificate serial: ${res.certificate.serial_hash}`);
  }

  async function publish(courseId) {
    await API(`/courses/${courseId}/publish`, { method: "POST" });
    await loadCourses();
  }

  async function loadProgress() {
    const res = await API("/progress");
    setProgress(res.items);
    setView("progress");
  }

  const role = user?.role;

  return (
    <div className="container layout">
      <div className="nav">
        <div className="brand">MicroCourses</div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {!user ? (
            <button className="btn" onClick={() => setShowAuth(true)}>
              Login / Register
            </button>
          ) : (
            <>
              <span className="muted">
                {user.email} ({user.role})
              </span>
              <button
                className="btn"
                onClick={() => {
                  localStorage.clear();
                  setUser(null);
                }}
              >
                Logout
              </button>
            </>
          )}
        </div>
      </div>

      <div style={{ display: "flex", gap: 12 }}>
        <button
          className="btn"
          onClick={() => {
            setView("courses");
            loadCourses();
          }}
        >
          Courses
        </button>
        {user && role !== "admin" && (
          <button className="btn" onClick={loadProgress}>
            Progress
          </button>
        )}
        {role === "creator" && (
          <button className="btn" onClick={() => setView("creator")}>
            Creator Dashboard
          </button>
        )}
        {role === "admin" && (
          <button className="btn" onClick={() => setView("admin")}>
            Admin Review
          </button>
        )}
      </div>

      {view === "courses" && (
        <div className="grid">
          {courses.map((c) => (
            <div key={c.id} className="card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <h3 style={{ margin: 0 }}>{c.title}</h3>
                {role === "admin" && !c.published && (
                  <button className="btn" onClick={() => publish(c.id)}>
                    Publish
                  </button>
                )}
              </div>
              <p className="muted">{c.description || "No description"}</p>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn" onClick={() => openCourse(c)}>
                  Open
                </button>
                {user && role !== "admin" && (
                  <button className="btn" onClick={() => enroll(c.id)}>
                    Enroll
                  </button>
                )}
                {user && role === "learner" && <ApplyCreatorButton />}
              </div>
            </div>
          ))}
        </div>
      )}

      {view === "course" && currentCourse && (
        <div className="stack">
          <h2>{currentCourse.title}</h2>
          {currentCourse.asset_path && (
            <div className="card">
              <div className="muted">Course PDF</div>
              {user ? (
                <a
                  className="btn"
                  href={`/api/courses/${currentCourse.id}/asset`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open PDF
                </a>
              ) : (
                <div className="muted">Login and enroll to view</div>
              )}
            </div>
          )}
          <div className="progressbar">
            <span
              style={{
                width: `${Math.min(
                  100,
                  Math.round(
                    ((courseProgress.completed || 0) /
                      (courseProgress.total || 1)) *
                    100
                  )
                )}%`,
              }}
            />
          </div>
          <div className="grid">
            {lessons.map((l) => (
              <div key={l.id} className="card">
                <div
                  style={{ display: "flex", justifyContent: "space-between" }}
                >
                  <div>
                    <div className="muted">Lesson {l.order_index}</div>
                    <strong>{l.title}</strong>
                  </div>
                  {user &&
                    role !== "admin" &&
                    (enrolled ? (
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          className="btn"
                          onClick={() => navigate(`/learn/${l.id}`)}
                        >
                          View
                        </button>
                        <button
                          className="btn"
                          disabled={l.completed === 1}
                          onClick={() => complete(l.id)}
                        >
                          {l.completed === 1 ? "Completed" : "Mark Complete"}
                        </button>
                      </div>
                    ) : (
                      <button
                        className="btn"
                        onClick={() => enroll(currentCourse.id)}
                      >
                        Enroll to Start
                      </button>
                    ))}
                </div>
              </div>
            ))}
          </div>
          {user && role !== "admin" && (
            <button
              className="btn"
              onClick={() => issueCertificate(currentCourse.id)}
            >
              Get Certificate
            </button>
          )}
        </div>
      )}

      {view === "progress" && (
        <div className="stack">
          <h2>Progress</h2>
          <div className="grid">
            {progress.map((p) => (
              <div key={p.course_id} className="card">
                <strong>{p.course_title}</strong>
                <div className="muted">
                  {p.completed_lessons}/{p.total_lessons} lessons
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {view === "creator" && role === "creator" && (
        <CreatorDashboard
          onCreated={loadCourses}
          openCourse={openCourse}
          lessons={lessons}
          currentCourse={currentCourse}
        />
      )}

      {view === "admin" && role === "admin" && <AdminReview />}

      {showAuth && (
        <AuthModal
          onClose={() => setShowAuth(false)}
          onLogin={async (e, p) => {
            await login(e, p);
            setShowAuth(false);
          }}
          onRegister={async (e, p) => {
            await register(e, p);
            setShowAuth(false);
          }}
        />
      )}
      {view === "lesson" && currentLesson && (
        <div className="stack">
          <h2>{currentLesson.title}</h2>
          <div className="muted">
            Course: {currentCourse?.title || "Unknown"}
          </div>
          {currentLesson.asset_path && (
            <div className="card">
              <div className="muted">Lesson PDF</div>
              <a
                className="btn"
                href={`/api/lessons/${currentLesson.id}/asset`}
                target="_blank"
                rel="noreferrer"
              >
                Open PDF
              </a>
            </div>
          )}
          <div className="card">
            <div
              dangerouslySetInnerHTML={{
                __html: (currentLesson.content || "").replace(/\n/g, "<br/>"),
              }}
            />
          </div>
          <div className="card">
            <div className="muted">Transcript</div>
            <pre style={{ whiteSpace: "pre-wrap" }}>
              {currentLesson.transcript}
            </pre>
          </div>
          {user && user.role === "learner" && (
            <div style={{ display: "flex", gap: 8 }}>
              <button
                className="btn"
                onClick={() => complete(currentLesson.id)}
              >
                Mark Complete
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AuthModal({ onClose, onLogin, onRegister }) {
  const [email, setEmail] = useState("learner@example.com");
  const [password, setPassword] = useState("password123");
  const [mode, setMode] = useState("login");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <button
          className="icon-btn modal-close"
          aria-label="Close"
          onClick={onClose}
        >
          ×
        </button>
        <h3 style={{ marginTop: 0, marginRight: 28 }}>
          {mode === "login" ? "Login" : "Register"}
        </h3>
        <div className="stack">
          <input
            className="input"
            placeholder="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            className="input"
            placeholder="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div style={{ display: "flex", gap: 8 }}>
            {mode === "login" ? (
              <button
                className="btn"
                disabled={loading}
                onClick={async () => {
                  setError("");
                  if (!email) return setError("Email is required");
                  if (!password) return setError("Password is required");
                  try {
                    setLoading(true);
                    await onLogin(email, password);
                  } catch (e) {
                    setError(e?.error?.message || "Invalid email or password");
                  } finally {
                    setLoading(false);
                  }
                }}
              >
                Login
              </button>
            ) : (
              <>
                <button
                  className="btn"
                  disabled={loading}
                  onClick={async () => {
                    setError("");
                    if (!email) return setError("Email is required");
                    if (!password) return setError("Password is required");
                    try {
                      setLoading(true);
                      await onRegister(email, password);
                    } catch (e) {
                      setError(e?.error?.message || "Registration failed");
                    } finally {
                      setLoading(false);
                    }
                  }}
                >
                  Register as Learner
                </button>
                <button
                  className="btn"
                  disabled={loading}
                  onClick={async () => {
                    try {
                      setError("");
                      if (!email) return setError("Email is required");
                      if (!password) return setError("Password is required");
                      setLoading(true);
                      await API("/auth/register", {
                        method: "POST",
                        body: JSON.stringify({ email, password }),
                      });
                      // Not logging in here; just submit creator application and inform user
                      const loginRes = await API("/auth/login", {
                        method: "POST",
                        body: JSON.stringify({ email, password }),
                      });
                      localStorage.setItem("token", loginRes.token);
                      localStorage.setItem(
                        "user",
                        JSON.stringify(loginRes.user)
                      );
                      try {
                        await API("/creator/apply", {
                          method: "POST",
                          body: JSON.stringify({ bio: "Creator applicant" }),
                        });
                      } catch (err) {
                        console.warn("creator apply failed", err);
                      }
                      localStorage.clear();
                      alert(
                        "Application submitted. Please wait for admin approval before logging in."
                      );
                      onClose();
                    } catch (e) {
                      setError(e?.error?.message || "Registration failed");
                    } finally {
                      setLoading(false);
                    }
                  }}
                >
                  Register as Creator
                </button>
              </>
            )}
          </div>
          {error && <div className="error">{error}</div>}
          <div className="muted">
            {mode === "login" ? (
              <span>
                New here?{" "}
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    setMode("register");
                  }}
                >
                  Create an account
                </a>
              </span>
            ) : (
              <span>
                Have an account?{" "}
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    setMode("login");
                  }}
                >
                  Login
                </a>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function CreatorDashboard({
  onCreated,
  openCourse,
  lessons = [],
  currentCourse = null,
}) {
  const [title, setTitle] = useState("New Course");
  const [description, setDescription] = useState("");
  const [courseId, setCourseId] = useState(null);
  const [assetPath, setAssetPath] = useState(null);
  const [lessonTitle, setLessonTitle] = useState("Lesson 1");
  const [lessonContent, setLessonContent] = useState("Hello world");
  const [orderIndex, setOrderIndex] = useState(1);
  const [myCourses, setMyCourses] = useState([]);
  const [selectedLessonId, setSelectedLessonId] = useState(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");

  useEffect(() => {
    loadMyCourses();
  }, []);

  async function loadMyCourses() {
    const res = await API("/courses");
    const user = JSON.parse(localStorage.getItem("user") || "{}");
    const mine = (res.items || []).filter((c) => c.creator_id === user.id);
    setMyCourses(mine);
  }

  async function createCourse() {
    const res = await API("/courses", {
      method: "POST",
      body: JSON.stringify({ title, description }),
    });
    setCourseId(res.id);
    onCreated?.();
    await loadMyCourses();
  }

  async function addLesson() {
    if (!courseId) return alert("Create a course first");
    await API(`/courses/${courseId}/lessons`, {
      method: "POST",
      body: JSON.stringify({
        title: lessonTitle,
        content: lessonContent,
        order_index: Number(orderIndex),
      }),
    });
    alert("Lesson added");
    await loadMyCourses();
  }

  async function updateLesson() {
    if (!selectedLessonId) return alert("Select a lesson to edit");
    await API(`/lessons/${selectedLessonId}`, {
      method: "PUT",
      body: JSON.stringify({ title: editTitle, content: editContent }),
    });
    alert("Lesson updated");
    setSelectedLessonId(null);
    setEditTitle("");
    setEditContent("");
    await loadMyCourses();
  }

  async function deleteLesson(id) {
    if (!confirm("Delete lesson?")) return;
    await API(`/lessons/${id}`, { method: "DELETE" });
    await loadMyCourses();
  }

  async function uploadLessonPdf(lessonId, file) {
    const form = new FormData();
    form.append("file", file);
    const token = localStorage.getItem("token");
    const res = await fetch(`/api/lessons/${lessonId}/asset`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
    const json = await res.json();
    if (!res.ok) return alert(json?.error?.message || "Upload failed");
    await loadMyCourses();
  }

  async function uploadPdf(file) {
    if (!courseId) return alert("Create course first");
    const form = new FormData();
    form.append("file", file);
    const token = localStorage.getItem("token");
    const res = await fetch(`/api/courses/${courseId}/asset`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
    const json = await res.json();
    if (!res.ok) return alert(json?.error?.message || "Upload failed");
    setAssetPath(json.asset_path);
    alert("PDF uploaded");
    await loadMyCourses();
  }

  return (
    <div className="card stack">
      <h3>Creator Dashboard</h3>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <strong>My Courses</strong>
        <button className="btn" onClick={loadMyCourses}>
          Refresh
        </button>
      </div>
      <div className="grid">
        {myCourses.map((c) => (
          <div key={c.id} className="card">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <div>
                <strong>{c.title}</strong>
                <div className="muted">
                  {c.published ? "Published" : "Awaiting admin publish"}
                </div>
                {c.asset_path ? (
                  <div className="muted">PDF uploaded</div>
                ) : (
                  <div className="muted">No PDF</div>
                )}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  className="btn"
                  onClick={() => (
                    window.scrollTo({ top: 0, behavior: "smooth" }),
                    setCourseId(c.id)
                  )}
                >
                  Select
                </button>
                <button className="btn" onClick={() => openCourse(c)}>
                  Open
                </button>
              </div>
            </div>
            <div className="muted">Lessons</div>
            <div className="grid">
              {(lessons || [])
                .filter(
                  (l) => l.course_id === c.id || currentCourse?.id === c.id
                )
                .map((l) => (
                  <div key={l.id} className="card">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <div>
                        <strong>
                          #{l.order_index} {l.title}
                        </strong>
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          className="btn"
                          onClick={() => {
                            setSelectedLessonId(l.id);
                            setEditTitle(l.title);
                            setEditContent(l.content || "");
                          }}
                        >
                          Edit
                        </button>
                        <button
                          className="btn"
                          onClick={() => deleteLesson(l.id)}
                        >
                          Delete
                        </button>
                        <input
                          className="input"
                          type="file"
                          accept="application/pdf"
                          onChange={(e) =>
                            e.target.files?.[0] &&
                            uploadLessonPdf(l.id, e.target.files[0])
                          }
                        />
                      </div>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        ))}
      </div>

      <input
        className="input"
        placeholder="Course title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <input
        className="input"
        placeholder="Course description"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <button className="btn" onClick={createCourse}>
        Create Course
      </button>
      {courseId && <div className="muted">Course ID: {courseId}</div>}
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input
          className="input"
          type="file"
          accept="application/pdf"
          onChange={(e) => e.target.files?.[0] && uploadPdf(e.target.files[0])}
        />
        {assetPath && <span className="muted">PDF attached</span>}
      </div>
      <div
        style={{
          height: 1,
          background: "rgba(255,255,255,0.1)",
          margin: "8px 0",
        }}
      />
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr 120px 120px",
          gap: 8,
        }}
      >
        <input
          className="input"
          placeholder="Lesson title"
          value={lessonTitle}
          onChange={(e) => setLessonTitle(e.target.value)}
        />
        <input
          className="input"
          placeholder="Lesson content"
          value={lessonContent}
          onChange={(e) => setLessonContent(e.target.value)}
        />
        <input
          className="input"
          placeholder="Order index"
          type="number"
          value={orderIndex}
          onChange={(e) => setOrderIndex(e.target.value)}
        />
        <button className="btn" onClick={addLesson}>
          Add Lesson
        </button>
      </div>
      {selectedLessonId && (
        <div className="card" style={{ marginTop: 8 }}>
          <div className="muted">Editing lesson #{selectedLessonId}</div>
          <div className="stack">
            <input
              className="input"
              placeholder="Title"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
            />
            <input
              className="input"
              placeholder="Content"
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
            />
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn" onClick={updateLesson}>
                Save
              </button>
              <button className="btn" onClick={() => setSelectedLessonId(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ApplyCreatorButton() {
  const [sent, setSent] = useState(false);
  async function apply() {
    await API("/creator/apply", {
      method: "POST",
      body: JSON.stringify({ bio: "I want to teach." }),
    });
    setSent(true);
  }
  return (
    <button className="btn" onClick={apply} disabled={sent}>
      {sent ? "Applied" : "Apply as Creator"}
    </button>
  );
}

function AdminReview() {
  const [courses, setCourses] = useState([]);
  const [apps, setApps] = useState([]);
  useEffect(() => {
    load();
  }, []);
  async function load() {
    const res = await API("/admin/review/courses");
    setCourses(res.items);
    const appsRes = await API("/admin/creator-applications?status=pending");
    setApps(appsRes.items);
  }
  async function publish(id) {
    await API(`/courses/${id}/publish`, { method: "POST" });
    await load();
  }
  async function approve(appId) {
    await API(`/admin/creator-applications/${appId}/approve`, {
      method: "POST",
    });
    await load();
  }
  return (
    <div className="stack">
      <h3>Pending Creator Applications</h3>
      <div className="grid">
        {apps.map((a) => (
          <div key={a.id} className="card">
            <strong>{a.email}</strong>
            <div className="muted">{a.bio || "No bio"}</div>
            <button className="btn" onClick={() => approve(a.id)}>
              Approve
            </button>
          </div>
        ))}
      </div>
      <h3>Courses</h3>
      <div className="grid">
        {courses.map((c) => (
          <div key={c.id} className="card">
            <strong>{c.title}</strong>
            <div className="muted">By creator #{c.creator_id}</div>
            {!c.published && (
              <button className="btn" onClick={() => publish(c.id)}>
                Publish
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export default App;
