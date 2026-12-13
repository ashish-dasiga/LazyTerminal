import { Router, Request, Response } from 'express';
import {
  getLiveCliCatalog,
  inspectCliStatus,
  executeInstallTool,
  getCapabilityMatrix,
  launchCliAgent,
} from '../services/cliDetector';
import { runDebugManager } from '../services/runDebugService';
import { previewManager } from '../services/previewService';
import { previewProxy } from '../host/previewProxy';

export const shreyaRouter = Router();

// ==========================================
// 1. CLI TOOLING & AI AGENT ENDPOINTS (S1-S3)
// ==========================================

shreyaRouter.get('/cli/matrix', (_req: Request, res: Response) => {
  res.json(getCapabilityMatrix());
});

shreyaRouter.get('/cli/tools', async (_req: Request, res: Response) => {
  try {
    const catalog = await getLiveCliCatalog();
    res.json(catalog);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

shreyaRouter.get('/cli/check', async (req: Request, res: Response) => {
  try {
    const name = String(req.query.name || '');
    if (!name) {
      res.status(400).json({ error: 'Query parameter "name" is required' });
      return;
    }
    const status = await inspectCliStatus(name);
    res.json(status);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

shreyaRouter.get('/cli/status/:name', async (req: Request, res: Response) => {
  try {
    const name = String(req.params.name || '');
    const status = await inspectCliStatus(name);
    res.json(status);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

shreyaRouter.post('/cli/launch', async (req: Request, res: Response) => {
  try {
    const { toolId, workingDir, args, env } = req.body || {};
    if (!toolId) {
      res.status(400).json({ error: 'Body parameter "toolId" is required' });
      return;
    }
    const result = await launchCliAgent({ toolId, workingDir, args, env });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

shreyaRouter.post('/cli/install', async (req: Request, res: Response) => {
  try {
    const { toolId } = req.body || {};
    if (!toolId) {
      res.status(400).json({ error: 'Body parameter "toolId" is required' });
      return;
    }
    const result = await executeInstallTool(toolId);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. PREVIEW & DEV SERVER ENDPOINTS (S5)
// ==========================================

shreyaRouter.get('/preview/lan-ip', (_req: Request, res: Response) => {
  const ip = previewManager.getHostLanIp();
  res.json({ ip });
});

/** Servers on the PC, each with a preview proxy port the phone can open (see host/previewProxy). */
async function listServersWithProxy() {
  const servers = await previewManager.scanDevServers();
  for (const server of servers) {
    if (server.status === 'active') {
      try {
        server.previewPort = await previewProxy.ensureProxy(server.port);
        await previewProxy.refreshTarget(server.port);
      } catch {
        server.previewPort = undefined;
      }
    } else {
      server.previewPort = previewProxy.getProxyPort(server.port) ?? undefined;
    }
  }
  return servers;
}

shreyaRouter.get('/preview/servers', async (_req: Request, res: Response) => {
  res.json(await listServersWithProxy());
});

shreyaRouter.get('/preview/ports', async (_req: Request, res: Response) => {
  res.json({ ports: await listServersWithProxy() });
});

shreyaRouter.post('/preview/servers/start', async (req: Request, res: Response) => {
  try {
    const { command, port, workingDir } = req.body || {};
    if (!command || !port) {
      res.status(400).json({ error: 'Parameters "command" and "port" are required' });
      return;
    }
    const server = await previewManager.startDevServer(command, Number(port), workingDir);
    try {
      server.previewPort = await previewProxy.ensureProxy(server.port);
    } catch {
      // the list call retries
    }
    res.json(server);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

shreyaRouter.post('/preview/servers/stop', async (req: Request, res: Response) => {
  try {
    const { serverId } = req.body || {};
    if (!serverId) {
      res.status(400).json({ error: 'Parameter "serverId" is required' });
      return;
    }
    const port = previewManager.listDevServers().find((s) => s.id === serverId)?.port;
    await previewManager.stopDevServer(serverId);
    if (port) previewProxy.closeProxy(port);
    res.json({ success: true, serverId });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

shreyaRouter.post('/preview/python/run', async (req: Request, res: Response) => {
  try {
    const { scriptPath } = req.body || {};
    if (!scriptPath) {
      res.status(400).json({ error: 'Parameter "scriptPath" is required' });
      return;
    }
    const result = await previewManager.runPythonPreview(scriptPath);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

shreyaRouter.get('/preview/file-check', (req: Request, res: Response) => {
  const fileName = String(req.query.fileName || '');
  const result = previewManager.inspectFilePreviewCapability(fileName);
  res.json(result);
});

shreyaRouter.get('/preview/desktop-stream', (req: Request, res: Response) => {
  const appId = String(req.query.appId || 'default-desktop-app');
  res.json(previewManager.getDesktopAppStream(appId));
});

shreyaRouter.get('/preview/desktop/:appId', (req: Request, res: Response) => {
  const appId = String(req.params.appId || 'default-desktop-app');
  res.json(previewManager.getDesktopAppStream(appId));
});

// ==========================================
// 3. RUN / DEBUG TASK ENDPOINTS (S4)
// ==========================================

shreyaRouter.get('/run-debug/detect', (req: Request, res: Response) => {
  const targetDir = String(req.query.path || process.cwd());
  const inspection = runDebugManager.inspectProject(targetDir);
  res.json(inspection);
});

shreyaRouter.post('/run-debug/start', (req: Request, res: Response) => {
  try {
    const { taskId, command, args, workingDir } = req.body || {};
    if (!taskId || !command) {
      res.status(400).json({ error: 'Parameters "taskId" and "command" are required' });
      return;
    }
    const record = runDebugManager.startTask(taskId, command, args || [], workingDir);
    res.json(record);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

shreyaRouter.post('/run-debug/stop', (req: Request, res: Response) => {
  const { taskId } = req.body || {};
  if (!taskId) {
    res.status(400).json({ error: 'Parameter "taskId" is required' });
    return;
  }
  const stopped = runDebugManager.stopTask(taskId);
  res.json({ success: stopped, taskId });
});

shreyaRouter.get('/run-debug/tasks', (_req: Request, res: Response) => {
  const list = runDebugManager.listAllTasks();
  res.json(list);
});

shreyaRouter.get('/run-debug/tasks/:id', (req: Request, res: Response) => {
  const status = runDebugManager.getTaskStatus(req.params.id);
  if (!status) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }
  res.json(status);
});
