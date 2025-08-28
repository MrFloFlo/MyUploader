const express = require('express');
const formidableMiddleware = require('express-formidable');
const fs = require('fs');
const path = require('path');
const router = express.Router();


router.use(formidableMiddleware({
    multiples: true, // support multiple file uploads
    keepExtensions: true
}));

// Base directory where projects are stored
const PROJECTS_DIR = path.join(__dirname, 'projects');

function getProjectPath(projectName) {
    return path.join(PROJECTS_DIR, projectName);
}

// Rename file
router.post('/projectsfiles/:projectName/rename', (req, res) => {
    const { projectName } = req.params;
    const { oldFileName, newFileName } = req.fields;

    const projectPath = getProjectPath(projectName);
    const oldPath = path.join(projectPath, oldFileName);
    const newPath = path.join(projectPath, newFileName);

    fs.rename(oldPath, newPath, err => {
        if (err) return res.json({ success: false, error: err.message });
        res.json({ success: true });
    });
});

// Delete file
router.post('/projectsfiles/:projectName/delete', (req, res) => {
    const { projectName } = req.params;
    const { fileName } = req.fields;

    const filePath = path.join(getProjectPath(projectName), fileName);
    fs.unlink(filePath, err => {
        if (err) return res.json({ success: false, error: err.message });
        res.json({ success: true });
    });
});

module.exports = router;
