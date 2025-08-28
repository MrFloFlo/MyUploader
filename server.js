const express = require('express');
const session = require('express-session');
const formidableMiddleware = require('express-formidable');
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const app = express();
const xml2js = require('xml2js');
const { format } = require('date-fns');
const http = require("http");
const { Server } = require("socket.io");

const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3009;
const PROJECTS_DIR = path.join(__dirname, 'projects');

// Ensure projects directory exists
if (!fs.existsSync(PROJECTS_DIR)) fs.mkdirSync(PROJECTS_DIR);

// Database connection pool
const db = mysql.createPool({
    host: 'localhost',
    user: 'root',        // change to your DB user
    password: '',        // change to your DB password
    database: 'myuploader'
});

const sessionMiddleware = session({
    secret: process.env.SESSION_SECRET || 'devsecret',
    resave: true,
    saveUninitialized: true,
    cookie: {
        httpOnly: true,       // Prevents JavaScript access to cookie (XSS protection)
        secure: false,        // Set true if behind HTTPS (in production)
        sameSite: "lax",      // Helps prevent CSRF (options: 'lax', 'strict', 'none')
        maxAge: 1000 * 60 * 60 * 2 // Expiration (2 hours here)
    }
})
// Middleware
app.use(sessionMiddleware);

io.use((socket, next) => {
    sessionMiddleware(socket.request, {}, next);
});


// Use express-formidable for all routes
app.use(formidableMiddleware({
    multiples: true, // support multiple file uploads
    keepExtensions: true
}));

app.use(express.static('public'));

// ---------------------- Routers ------------------------------ //
const projectRoutes = require('./projectRouter');
app.use(projectRoutes);

// ---------------------- Auth Middleware ---------------------- //
function requireLogin(req, res, next) {
    if (req.session.userId) return next();
    res.redirect('/login')
}




// ----------------------- Helper functions -----------------------//
async function getProjectList() {
    const projects = [];

    if (!fs.existsSync(projectsDir)) return projects;

    const folders = fs.readdirSync(projectsDir, { withFileTypes: true });

    for (const folder of folders) {
        if (folder.isDirectory()) {
            const descPath = path.join(projectsDir, folder.name, "desc.xml");

            if (fs.existsSync(descPath)) {
                const xml = fs.readFileSync(descPath, "utf-8");

                try {
                    const result = await xml2js.parseStringPromise(xml);
                    const info = result.project || {};

                    projects.push({
                        name: info.name?.[0] || folder.name,
                        createdBy: info.createdBy?.[0] || "Unknown",
                        createdAt: info.createdAt?.[0] || "Unknown",
                        lastUpdatedBy: info.lastUpdatedBy?.[0] || "Unknown",
                        lastUpdatedAt: info.lastUpdatedAt?.[0] || "Unknown",
                    });
                } catch (err) {
                    console.error(`Error parsing ${descPath}:`, err);
                }
            } else {
                // No desc.xml found
                projects.push({
                    name: folder.name,
                    createdBy: "Unknown",
                    createdAt: "Unknown",
                    lastUpdatedBy: "Unknown",
                    lastUpdatedAt: "Unknown",
                });
            }
        }
    }

    return projects;
}

function saveFileMetadata(projectName, fileName, uploader) {
    const projectDir = path.join(PROJECTS_DIR, projectName);
    const metaFile = path.join(projectDir, 'file-meta.json');
    let metaData = {};

    if (fs.existsSync(metaFile)) {
        metaData = JSON.parse(fs.readFileSync(metaFile, 'utf-8'));
    }

    metaData[fileName] = {
        uploader,
        uploadedAt: new Date().toISOString()
    };

    fs.writeFileSync(metaFile, JSON.stringify(metaData, null, 2));
}

// 🔹 Function to get project comments from XML
function getComments(projectPath) {
    const filePath = path.join(projectPath, "comments.xml");
    if (!fs.existsSync(filePath)) {
        return [];
    }
    const xmlData = fs.readFileSync(filePath, "utf8");
    const json = xml2js(xmlData, { compact: true });
    if (!json.comments || !json.comments.comment) return [];
    return Array.isArray(json.comments.comment)
        ? json.comments.comment.map(c => c._text)
        : [json.comments.comment._text];
}

// 🔹 Function to save a new comment into XML
function saveComment(projectPath, comment) {
    const filePath = path.join(projectPath, "comments.xml");
    let comments = [];

    if (fs.existsSync(filePath)) {
        comments = getComments(projectPath);
    }

    comments.push(comment);

    const xmlObj = {
        comments: {
            comment: comments.map(c => ({ _text: c }))
        }
    };

    fs.writeFileSync(filePath, js2xml(xmlObj, { compact: true, spaces: 2 }));
}

function ensureCommentsFile(projectName) {
    const xmlFile = path.join(PROJECTS_DIR, projectName, "comments.xml");

    if (!fs.existsSync(xmlFile)) {
        const initialXML = `<?xml version="1.0" encoding="UTF-8"?>\n<comments></comments>`;
        fs.writeFileSync(xmlFile, initialXML, "utf8");
        console.log("Created new comments.xml for project:", projectName);
    }

    return xmlFile;
}

// ---------------------- Routes ---------------------- //

app.get('/', (req, res) => {
    if (!req.session.userId) return res.redirect('/login');
    res.sendFile(path.join(__dirname, 'public', 'projects.html'));
});

app.get('/login', (req, res) => {
    if (req.session.userId) return res.redirect('/');
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/register', (req, res) => {
    if (req.session.userId) return res.redirect('/');
    res.sendFile(path.join(__dirname, 'public', 'register.html'));
});

app.get('/projects', requireLogin, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'projects.html'));
});

app.get("/projects/:projectName", requireLogin, async (req, res) => {
    const { projectName } = req.params;
    const projectDir = path.join(PROJECTS_DIR, projectName);
    const descPath = path.join(projectDir, "desc.xml");

    let xmlContent = "";
    let desc = ""
    try {
        xmlContent = fs.readFileSync(descPath, 'utf8');
        const result = await xml2js.parseStringPromise(xmlContent);
        const info = result.project

        desc = info.description?.[0]
    } catch (err) {
        console.error(`Error reading desc.xml for project ${projectName}:`, err);
    }

    // Save to session
    req.session.projectName = projectName;
    req.session.projectDesc = desc;

    // Send project HTML page
    res.sendFile(path.join(__dirname, "public", "project.html"));
});

// ---------------------- Auth Actions ---------------------- //

app.post('/register', async (req, res) => {
    const { username, email, password } = req.fields;
    if (!username || !email || !password) {
        return res.json({ ok: false, error: 'Missing fields' });
    }

    try {
        const [rows] = await db.query(
            'SELECT * FROM users WHERE username=? OR email=?',
            [username, email]
        );
        if (rows.length > 0) {
            return res.json({ ok: false, error: 'Username or Email already exists' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        await db.query(
            'INSERT INTO users (username, email, password, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())',
            [username, email, hashedPassword]
        );

        res.json({ ok: true });
    } catch (err) {
        console.error(err);
        res.json({ ok: false, error: 'DB error' });
    }
});

app.post('/login', async (req, res) => {
    const { username, password } = req.fields;
    if (!username || !password) return res.json({ ok: false, error: 'Missing fields' });

    try {
        const [rows] = await db.query('SELECT * FROM users WHERE username=?', [username]);
        if (rows.length === 0) return res.json({ ok: false, error: 'Invalid credentials' });

        const user = rows[0];
        const match = await bcrypt.compare(password, user.password);
        if (!match) return res.json({ ok: false, error: 'Invalid credentials' });

        req.session.userId = user.id;
        req.session.username = user.username
        res.json({ ok: true });
    } catch (err) {
        console.error(err);
        res.json({ ok: false, error: 'DB error' });
    }
});

app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/login');
});

// ---------------------- Project Management ---------------------- //

app.post('/projects/create', requireLogin, async (req, res) => {
    const { project_name, description } = req.fields;
    if (!project_name) return res.json({ ok: false, error: 'Project name required' });

    const projectDir = path.join(PROJECTS_DIR, project_name);
    if (fs.existsSync(projectDir)) return res.json({ ok: false, error: 'Project already exists' });

    try {
        fs.mkdirSync(projectDir, { recursive: true });

        // Fetch current user
        const [rows] = await db.query("SELECT username FROM users WHERE id=?", [req.session.userId]);
        const creator = rows.length ? rows[0].username : "unknown";
        const now = new Date().toISOString();

        const descPath = path.join(projectDir, 'desc.xml');
        const xml = `
                <project>
                <name>${project_name}</name>
                <description>${description || ''}</description>
                <created>
                    <by>${creator}</by>
                    <at>${now}</at>
                </created>
                <lastUpdated>
                    <by>${creator}</by>
                    <at>${now}</at>
                </lastUpdated>
                </project>`.trim();

        fs.writeFileSync(descPath, xml);
        res.json({ ok: true });
    } catch (err) {
        console.error(err);
        res.json({ ok: false, error: 'Could not create project' });
    }
});


app.get("/projectslist", requireLogin, async (req, res) => {
    if (!fs.existsSync(PROJECTS_DIR)) return res.json([]);

    const folders = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })
        .filter(f => f.isDirectory())
        .map(f => f.name);

    const projects = [];

    for (const folder of folders) {
        const descFile = path.join(PROJECTS_DIR, folder, 'desc.xml');
        let project = { name: folder, description: "", creator: "", created_at: "", last_updated: "" };

        if (fs.existsSync(descFile)) {
            const xmlContent = fs.readFileSync(descFile, 'utf8');
            try {
                const result = await xml2js.parseStringPromise(xmlContent);
                const info = result.project;
                project.description = info.description?.[0] || "";
                project.creator = info.created[0].by || "";
                project.created_at = info.created[0].at || "";
                project.last_updated = info.lastUpdated[0].at || "";
            } catch (err) {
                console.error(`Failed to parse ${descFile}:`, err);
            }
        }

        projects.push(project);
    }
    // Sort projects from newest to oldest based on created_at
    projects.sort((a, b) => {
        const dateA = new Date(a.created_at);
        const dateB = new Date(b.created_at);
        return dateB - dateA; // newest first
    });

    res.json(projects);
});


app.get('/projects/:projectName/details', requireLogin, (req, res) => {
    const { projectName } = req.params;
    const projectDir = path.join(PROJECTS_DIR, projectName);
    const descPath = path.join(projectDir, 'desc.xml');

    if (!fs.existsSync(projectDir)) return res.status(404).json({ error: 'Project not found' });

    let desc = '';
    if (fs.existsSync(descPath)) {
        desc = fs.readFileSync(descPath, 'utf8');
    }

    res.json({ name: projectName, desc });
});

app.post('/projects/:projectName/upload', requireLogin, (req, res) => {
    const projectName = req.params.projectName;
    const projectDir = path.join(PROJECTS_DIR, projectName);
    if (!fs.existsSync(projectDir)) return res.json({ ok: false, error: 'Project not found' });

    const metaFile = path.join(projectDir, 'file-meta.json');
    let metaData = {};

    // Load existing metadata
    if (fs.existsSync(metaFile)) {
        metaData = JSON.parse(fs.readFileSync(metaFile, 'utf-8'));
    }

    try {
        const uploadedFiles = Array.isArray(req.files.files) ? req.files.files : [req.files.files];
        for (const file of uploadedFiles) {
            if (!file || !file.path || !file.name) continue;

            const dest = path.join(projectDir, file.name);
            fs.renameSync(file.path, dest);

            // Save metadata
            metaData[file.name] = {
                uploader: req.session.username,
                uploadedAt: new Date().toISOString()
            };
        }

        // Save updated metadata
        fs.writeFileSync(metaFile, JSON.stringify(metaData, null, 2));

        res.json({ ok: true });
    } catch (err) {
        console.error(err);
        res.json({ ok: false, error: 'File move error' });
    }
});

app.get('/project/currentProject', (req, res) => {
    if (req.session.projectName && req.session.projectDesc) {
        res.json({
            name: req.session.projectName,
            desc: req.session.projectDesc
        });
    } else {
        res.status(404).json({ error: 'No project selected' });
    }
});


// List project files (excluding desc.xml)
app.get('/projectsfiles/:projectName', requireLogin, (req, res) => {
    const projectName = req.params.projectName;
    const projectDir = path.join(PROJECTS_DIR, projectName);

    if (!fs.existsSync(projectDir)) return res.json({ files: [] });

    // Optional: metadata file
    const metaFile = path.join(projectDir, 'file-meta.json');
    let metaData = {};
    if (fs.existsSync(metaFile)) {
        metaData = JSON.parse(fs.readFileSync(metaFile, 'utf-8'));
    }

    const files = fs.readdirSync(projectDir, { withFileTypes: true })
        .filter(f => f.isFile() && f.name !== 'desc.xml' && f.name !== 'file-meta.json' && f.name !== 'comments.xml')
        .map(f => {
            const stats = fs.statSync(path.join(projectDir, f.name));
            const meta = metaData[f.name] || {};
            return {
                name: f.name,
                uploader: meta.uploader || 'Unknown',
                uploadedAt: meta.uploadedAt || stats.birthtime
            };
        });

    res.json({ files });
});

// Serve project files statically (excluding desc.xml)
app.use('/projectsfiles/:projectName/static', requireLogin, (req, res, next) => {
    const projectName = req.params.projectName;
    const projectDir = path.join(PROJECTS_DIR, projectName);



    // custom static middleware to block desc.xml
    const filePath = path.join(projectDir, req.path);
    if (path.basename(filePath) === 'desc.xml' || path.basename(filePath) === 'file-meta.json' || path.basename(filePath) === 'comments.xml') {
        return res.status(403).send('Access denied');
    }

    express.static(projectDir)(req, res, next);
});



app.post('/project/edit', requireLogin, async (req, res) => {
    const { oldName, newName, newDesc } = req.fields;

    if (!oldName || !newName) {
        return res.status(400).json({ error: 'Missing project name.' });
    }

    const oldDir = path.resolve(PROJECTS_DIR, oldName);
    const newDir = path.resolve(PROJECTS_DIR, newName);

    try {
        // Rename project folder if name changed
        if (oldName !== newName) {
            if (fs.existsSync(newDir)) {
                return res.status(400).json({ error: 'Project name already exists.' });
            }
            fs.renameSync(oldDir, newDir);
        }

        const descPath = path.join(newDir, 'desc.xml');

        let projectXml;
        try {
            // Read and parse XML, trimming whitespace
            const xmlData = fs.readFileSync(descPath, 'utf8').trim();
            projectXml = await xml2js.parseStringPromise(xmlData);
        } catch (err) {
            console.warn('desc.xml is invalid or missing, creating new XML.');
            // Create a fresh XML structure if parsing fails
            projectXml = {
                project: {
                    name: [newName],
                    description: [newDesc || ''],
                    created: [
                        { by: [req.session.username], at: [new Date().toISOString()] }
                    ],
                    lastUpdated: [
                        { by: [req.session.username], at: [new Date().toISOString()] }
                    ]
                }
            };
        }

        // Update name and description
        projectXml.project.name = [newName];
        projectXml.project.description = [newDesc || ''];
        projectXml.project.lastUpdated = [{
            by: [req.session.username],
            at: [new Date().toISOString()]
        }];

        // Build XML and write to file
        const builder = new xml2js.Builder({ headless: false, pretty: true });
        const newXml = builder.buildObject(projectXml);
        fs.writeFileSync(descPath, newXml, 'utf8');

        // Update session
        req.session.projectName = newName;
        req.session.projectDesc = newDesc || '';

        res.json({ success: true, name: newName, desc: newDesc || '' });
    } catch (err) {
        console.error('Error editing project:', err);
        res.status(500).json({ error: 'Failed to edit project.' });
    }
});

app.post('/project/delete', requireLogin, (req, res) => {
    const { projectName } = req.fields;

    if (!projectName) return res.status(400).json({ error: 'Missing project name.' });

    const projectDir = path.resolve(PROJECTS_DIR, projectName);

    try {
        if (!fs.existsSync(projectDir)) return res.status(404).json({ error: 'Project not found.' });

        // Delete folder recursively
        fs.rmSync(projectDir, { recursive: true, force: true });

        // Clear session if deleted project was current
        if (req.session.projectName === projectName) {
            req.session.projectName = null;
            req.session.projectDesc = null;
        }

        res.json({ success: true });
    } catch (err) {
        console.error('Error deleting project:', err);
        res.status(500).json({ error: 'Failed to delete project.' });
    }
});

// GET /users/search?q=usernamePart
app.get("/users/search", async (req, res) => {
    const q = req.query.q || "";
    if (!q) return res.json([]);

    try {
        const [rows] = await db.query(
            "SELECT username FROM users WHERE username LIKE ? LIMIT 10",
            [`%${q}%`]
        );
        res.json(rows);
    } catch (err) {
        console.error(err);
        res.status(500).json([]);
    }
});



// SOCKET CONNECTION

io.on("connection", socket => {
    const session = socket.request.session

    socket.on("newComment", data => {

        const xmlFile = path.join(PROJECTS_DIR, session.projectName, "comments.xml");

        // Ensure project folder exists
        if (!fs.existsSync(path.dirname(xmlFile))) {
            fs.mkdirSync(path.dirname(xmlFile), { recursive: true });
        }

        // Ensure comments.xml exists
        if (!fs.existsSync(xmlFile)) {
            fs.writeFileSync(xmlFile, `<comments></comments>`, "utf-8");
        }

        // Read existing XML
        fs.readFile(xmlFile, (err, xml) => {
            let comments = { comments: { comment: [] } };

            if (!err && xml) {
                try {
                    xml2js.parseString(xml, (parseErr, result) => {
                        if (!parseErr && result?.comments?.comment) {
                            comments = result;
                        }
                    });
                } catch (parseErr) {
                    console.error("❌ Error parsing XML:", parseErr);
                }
            }

            // Create new comment
            const newComment = {
                user: session.username,
                text: data.comment,
                date: new Date().toISOString()
            };

            comments.comments.comment.push(newComment);

            // Convert back to XML
            const builder = new xml2js.Builder();
            const xmlString = builder.buildObject(comments);

            // Save file
            fs.writeFile(xmlFile, xmlString, err => {
                if (err) {
                    console.error("❌ Error writing comments:", err);
                    return;
                }

                const sortedComments = comments.comments.comment.sort((a, b) => {
                    return new Date(b.date) - new Date(a.date);
                });

                // Broadcast updated list
                io.emit("updateComments", sortedComments);
                console.log(`💬 Comment saved in ${xmlFile}`);
            });
        });
    });

    socket.on("requestComments", () => {
        try {
            const xmlFile = path.join(PROJECTS_DIR, session.projectName, "comments.xml");

            if (fs.existsSync(xmlFile)) {
                fs.readFile(xmlFile, (err, xml) => {
                    if (!err) {
                        xml2js.parseString(xml, (parseErr, result) => {
                            if (!parseErr && result?.comments?.comment) {
                                const sortedComments = result.comments.comment.sort((a, b) => {
                                    return new Date(b.date) - new Date(a.date);
                                });
                                socket.emit("updateComments", sortedComments);
                            }
                        });
                    }
                });
            } else {
                socket.emit("updateComments", []); // empty list
            }
        } catch {

        }

    });
});




server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
