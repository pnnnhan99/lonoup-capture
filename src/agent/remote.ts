import { remoteSettings } from './remote-auth';
import { startRemote } from './remote-server';

const settings = remoteSettings(process.env);
const gateway = await startRemote(settings);
console.log('LonoUp Remote MCP listening on loopback port ' + gateway.server.port);

let shutdown: Promise<void> | undefined;
function stop() {
  shutdown ??= gateway.close();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
