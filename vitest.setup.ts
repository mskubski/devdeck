import os from 'node:os';
import path from 'node:path';

// Tests schreiben nie in den echten Agent-Ordner (~/.devdeck); je Testprozess ein eigener, damit sie sich nicht stören
process.env.DEVDECK_AGENT_CONFIG = path.join(os.tmpdir(), `devdeck-vitest-${process.pid}`, 'agent.json');
