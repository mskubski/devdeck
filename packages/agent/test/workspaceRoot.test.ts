import { describe, expect, it } from 'vitest';
import { workspaceRootProblem } from '../src/config.js';

describe('workspaceRootProblem (agent.configure darf den Root nicht beliebig aufweiten)', () => {
  const home = '/home/anna';

  it('lehnt das Dateisystem-Root, das Home-Verzeichnis und dessen Elternordner ab', () => {
    expect(workspaceRootProblem('/', home, 'linux')).not.toBeNull();
    expect(workspaceRootProblem('/home', home, 'linux')).not.toBeNull();
    expect(workspaceRootProblem('/home/anna', home, 'linux')).not.toBeNull();
  });

  it('lehnt Zugangsdaten-Ordner und Systemordner ab', () => {
    expect(workspaceRootProblem('/home/anna/.ssh', home, 'linux')).not.toBeNull();
    expect(workspaceRootProblem('/home/anna/.ssh/keys', home, 'linux')).not.toBeNull();
    expect(workspaceRootProblem('/etc', home, 'linux')).not.toBeNull();
    expect(workspaceRootProblem('/usr/local/share', home, 'linux')).not.toBeNull();
  });

  it('erlaubt normale Unterordner', () => {
    expect(workspaceRootProblem('/home/anna/Development', home, 'linux')).toBeNull();
    expect(workspaceRootProblem('/srv/projects', home, 'linux')).toBeNull();
  });

  it('Windows: Laufwerks-Root, Users-Ordner, Home und Systemordner abgelehnt, Unterordner erlaubt', () => {
    const winHome = 'C:\\Users\\Anna';
    expect(workspaceRootProblem('C:\\', winHome, 'win32')).not.toBeNull();
    expect(workspaceRootProblem('C:\\Users', winHome, 'win32')).not.toBeNull();
    expect(workspaceRootProblem('c:\\users\\anna', winHome, 'win32')).not.toBeNull();
    expect(workspaceRootProblem('C:\\Users\\Anna\\.ssh', winHome, 'win32')).not.toBeNull();
    expect(workspaceRootProblem('C:\\Windows\\System32', winHome, 'win32')).not.toBeNull();
    expect(workspaceRootProblem('C:\\Program Files\\x', winHome, 'win32')).not.toBeNull();
    expect(workspaceRootProblem('C:\\Users\\Anna\\Development', winHome, 'win32')).toBeNull();
    expect(workspaceRootProblem('D:\\DEVDECK\\DEV', winHome, 'win32')).toBeNull();
  });
});
