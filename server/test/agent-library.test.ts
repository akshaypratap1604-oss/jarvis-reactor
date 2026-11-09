import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentLibrary, scanLibrary, slugId } from '../src/agents/library.js';
import { LibraryRunner, missingPackage } from '../src/agents/library-runner.js';
import { KillSwitch } from '../src/killswitch.js';

/** A tiny copy of the awesome-llm-apps layout. */
function fixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-lib-'));
  const repo = path.join(root, 'awesome-llm-apps-main');
  const w = (rel: string, text: string) => {
    const f = path.join(repo, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  w('starter_ai_agents/ai_travel_agent/README.MD', '## ‍🛫 AI Travel Agent\n\n![img](x.png)\n\nThis Streamlit app is an AI-powered travel agent that plans itineraries.\n');
  w('starter_ai_agents/ai_travel_agent/requirements.txt', 'streamlit\nagno\nopenai\n');
  w('starter_ai_agents/ai_travel_agent/travel_agent.py', 'import streamlit as st\nfrom agno.models.openai import OpenAIChat\nOpenAIChat(id="gpt-4o")\nkey = os.getenv("SERP_API_KEY")\n');
  w('starter_ai_agents/ai_travel_agent/local_travel_agent.py', 'import streamlit as st\nfrom agno.models.ollama import Ollama\n');
  w('rag_tutorials/x/backend/requirements.txt', 'fastapi\n');
  w('rag_tutorials/x/backend/README.md', '# Backend\n\nThe FastAPI server for the multimodal RAG demo app.\n');
  w('rag_tutorials/x/backend/server.py', 'import google.genai\nif __name__ == "__main__":\n  pass\n');
  w('agent_skills/dependency-doctor/SKILL.md', '# Dependency Doctor\n\nFinds broken or risky dependencies in a project.\n');
  w('generative_ui_agents/demo/package.json', '{"scripts":{"dev":"next dev"}}');
  w('generative_ui_agents/demo/node_modules/x/package.json', '{}');
  return root;
}

describe('Agent Library scan', () => {
  it('finds apps, names them and picks the local entry first', () => {
    const apps = scanLibrary(fixture());
    expect(apps.map((a) => a.id).sort()).toEqual(['agent-skills--dependency-doctor', 'generative-ui-agents--demo', 'rag-tutorials--x--backend', 'starter-ai-agents--ai-travel-agent']);
    const travel = apps.find((a) => a.id === 'starter-ai-agents--ai-travel-agent')!;
    expect(travel.name).toBe('AI Travel Agent');
    expect(travel.kind).toBe('streamlit');
    expect(travel.entries[0]).toBe('local_travel_agent.py');
    expect(travel.local).toBe(true);
    expect(travel.redirectable).toBe(true);
    expect(travel.models).toContain('gpt-4o');
    expect(travel.envVars).toContain('SERP_API_KEY');
    expect(travel.description).toMatch(/travel agent that plans/);
    expect(travel.categoryLabel).toBe('Starter agents');
    const backend = apps.find((a) => a.id === 'rag-tutorials--x--backend')!;
    expect(backend.name).toBe('X (Backend)');
    expect(backend.kind).toBe('script');
    expect(backend.providers).toContain('gemini');
    expect(apps.find((a) => a.id === 'agent-skills--dependency-doctor')!.kind).toBe('skill');
    expect(apps.find((a) => a.id === 'generative-ui-agents--demo')!.kind).toBe('node');
  });

  it('ids are safe slugs', () => {
    expect(slugId('advanced_ai_agents\\multi agent/../x')).toMatch(/^[a-z0-9-]+$/);
  });

  it('reports a missing folder', () => {
    const lib = new AgentLibrary(path.join(os.tmpdir(), 'no-such-agents-folder-xyz'));
    expect(lib.list()).toMatchObject({ found: false, apps: [] });
  });
});

describe('missingPackage', () => {
  it('reads the pip hint first, then "No module named"', () => {
    expect(
      missingPackage([
        "ModuleNotFoundError: No module named 'greenlet'",
        "ImportError: The SQLAlchemy asyncio module requires greenlet. use the 'sqlalchemy[asyncio]' install target:  'pip install sqlalchemy[asyncio]'",
      ]),
    ).toBe('sqlalchemy[asyncio]');
    expect(missingPackage(["ModuleNotFoundError: No module named 'cv2'"])).toBe('opencv-python');
    expect(missingPackage(["No module named 'duckduckgo_search.x'"])).toBe('ddgs');
    expect(missingPackage(['`ddgs` not installed. Please install using `pip install ddgs`'])).toBe('ddgs');
    expect(missingPackage(['> python.exe -m pip install --disable-pip-version-check -r requirements.txt'])).toBeNull();
    expect(missingPackage(['pip install "x; rm -rf /"'])).toBe('x');
    expect(missingPackage(['all good'])).toBeNull();
  });
});

describe('Library runner', () => {
  const make = (env: NodeJS.ProcessEnv = {}) => {
    const lib = new AgentLibrary(fixture());
    const ks = new KillSwitch(null);
    const runner = new LibraryRunner({ library: lib, envsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-envs-')), killSwitch: ks, env });
    return { lib, ks, runner };
  };

  it('uses OmniRoute only when its key is set, else Ollama', () => {
    expect(make().runner.llm()).toMatchObject({ mode: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', available: true });
    expect(make({ OMNIROUTE_API_KEY: 'sk-test-123' }).runner.llm()).toMatchObject({ mode: 'omniroute', baseUrl: 'http://localhost:20128/v1', available: true });
    expect(make().runner.llm('omniroute').available).toBe(false);
  });

  it('refuses skills, unknown ids, OmniRoute without a key, and anything while the kill switch is on', () => {
    const { runner, ks } = make();
    expect(() => runner.launch('agent-skills--dependency-doctor')).toThrow(/skill/);
    expect(() => runner.launch('nope')).toThrow(/not found/);
    expect(() => runner.launch('starter-ai-agents--ai-travel-agent', { llm: 'omniroute' })).toThrow(/OMNIROUTE_API_KEY/);
    ks.engage('test');
    expect(() => runner.launch('starter-ai-agents--ai-travel-agent')).toThrow(/Kill switch/);
  });

  it('never hands Jarvis secrets to a launched app', () => {
    const { runner } = make({ PATH: '/bin', GEMINI_API_KEY: 'AIzaSECRET', TELEGRAM_BOT_TOKEN: '1:x', KEYS_SECRET: 'abc', OMNIROUTE_API_KEY: 'sk-omni-1' });
    const env = (runner as unknown as { childEnv: (t: unknown, p: number | null) => NodeJS.ProcessEnv }).childEnv(runner.llm(), 8601);
    expect(env.PATH).toBe('/bin');
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(env.KEYS_SECRET).toBeUndefined();
    expect(env.OPENAI_BASE_URL).toBe('http://localhost:20128/v1');
    expect(env.OPENAI_API_KEY).toBe('sk-omni-1');
    expect(env.PORT).toBe('8601');
  });
});
