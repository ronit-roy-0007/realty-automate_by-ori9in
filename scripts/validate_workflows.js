'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const WORKFLOWS = path.join(ROOT, 'workflows');
const SCHEMAS = path.join(ROOT, 'schemas');
let failures = 0;

function fail(message) {
  failures += 1;
  console.error(`ERROR: ${message}`);
}

function jsonFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? jsonFiles(full) : entry.name.endsWith('.json') ? [full] : [];
  });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${path.relative(ROOT, file)} is not valid JSON: ${error.message}`);
    return null;
  }
}

for (const file of jsonFiles(SCHEMAS)) readJson(file);

const workflowFiles = jsonFiles(WORKFLOWS).filter((file) => !file.includes(`${path.sep}code${path.sep}`));
const workflows = new Map();
const workflowIds = new Set();
const webhookPaths = new Map();

for (const file of workflowFiles) {
  const relative = path.relative(ROOT, file);
  const workflow = readJson(file);
  if (!workflow) continue;
  if (!Array.isArray(workflow.nodes)) fail(`${relative} must contain a nodes array`);
  if (!workflow.connections || typeof workflow.connections !== 'object') fail(`${relative} must contain a connections object`);
  const names = new Set();
  for (const node of workflow.nodes || []) {
    if (!node || typeof node !== 'object' || !node.name || !node.type) {
      fail(`${relative} contains a node without name/type`);
      continue;
    }
    if (names.has(node.name)) fail(`${relative} has duplicate node name: ${node.name}`);
    names.add(node.name);
    if (node.type === 'n8n-nodes-base.webhook' && node.parameters && node.parameters.path) {
      const key = `${node.parameters.httpMethod || 'GET'} ${node.parameters.path}`;
      if (webhookPaths.has(key)) fail(`duplicate webhook path ${key}: ${relative} and ${webhookPaths.get(key)}`);
      webhookPaths.set(key, relative);
    }
  }
  for (const [source, outputs] of Object.entries(workflow.connections || {})) {
    if (!names.has(source)) fail(`${relative} connection source does not exist: ${source}`);
    for (const branches of Object.values(outputs || {})) {
      for (const branch of branches || []) {
        for (const target of branch || []) {
          if (target && target.node && !names.has(target.node)) fail(`${relative} connection target does not exist: ${target.node}`);
        }
      }
    }
  }
  const workflowName = workflow.name || path.basename(file, '.json');
  if (workflows.has(workflowName)) fail(`duplicate workflow name: ${workflowName}`);
  workflows.set(workflowName, relative);
  if (workflow.id) workflowIds.add(workflow.id);
}

for (const [workflowName, relative] of workflows) {
  const workflow = readJson(path.join(ROOT, relative));
  for (const node of workflow?.nodes || []) {
    if (node.type !== 'n8n-nodes-base.executeWorkflow') continue;
    const reference = node.parameters?.workflowId;
    const referencedName = reference && typeof reference === 'object' ? reference.value : reference;
    if (!referencedName || (!workflows.has(referencedName) && !workflowIds.has(referencedName))) {
      fail(`${relative} references missing sub-workflow: ${referencedName || '(empty)'}`);
    }
  }
}

if (workflowFiles.length === 0) {
  console.log('No importable workflow JSON files yet; Phase 1 validation passed for schemas and scripts.');
} else {
  console.log(`Validated ${workflowFiles.length} workflow JSON file(s).`);
}

if (failures) process.exitCode = 1;
else console.log('Workflow/schema validation passed.');
