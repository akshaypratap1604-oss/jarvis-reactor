import React, { useMemo } from 'react';
import { BrainCircuit } from 'lucide-react';
import { mockBrain } from '../../data/mock.js';
import Panel from './Panel';
import ProgressBar from './ProgressBar';

const LAYERS = [
  { x: 36, ys: [34, 76, 118, 160] },
  { x: 104, ys: [24, 62, 100, 138, 176] },
  { x: 172, ys: [30, 60, 90, 120, 150, 180] },
  { x: 238, ys: [52, 100, 148] },
  { x: 300, ys: [78, 122] },
];

function buildGraph() {
  const nodes = [];
  const layers = LAYERS.map((layer, layerIndex) =>
    layer.ys.map((y, nodeIndex) => {
      const node = {
        id: `${layerIndex}-${nodeIndex}`,
        x: layer.x,
        y,
        layer: layerIndex,
        index: nodes.length,
      };
      nodes.push(node);
      return node;
    })
  );

  const links = [];
  layers.slice(0, -1).forEach((layer, layerIndex) => {
    const nextLayer = layers[layerIndex + 1];
    layer.forEach((node, nodeIndex) => {
      const targetIndex = Math.floor((nodeIndex / layer.length) * nextLayer.length);
      links.push({ from: node, to: nextLayer[targetIndex] });
      if (nodeIndex % 2 === 0) {
        links.push({ from: node, to: nextLayer[(targetIndex + 1) % nextLayer.length] });
      }
    });
  });

  return { nodes, links };
}

export default function BrainPanel({ order }) {
  const graph = useMemo(buildGraph, []);

  return (
    <Panel
      title="AGI Brain"
      subtitle="Neural activity mesh"
      order={order}
      className="hud-brain"
      actions={
        <span className="hud-state-chip is-live">
          <BrainCircuit size={13} aria-hidden="true" />
          {mockBrain.status}
        </span>
      }
    >
      <div className="brain-canvas">
        <svg viewBox="0 0 334 204" role="img" aria-label="Animated neural network with twenty nodes and pulsing links">
          <g>
            {graph.links.map((link, index) => (
              <line
                key={`link-${index}`}
                className="brain-link"
                x1={link.from.x}
                y1={link.from.y}
                x2={link.to.x}
                y2={link.to.y}
              />
            ))}
          </g>
          <g>
            {graph.links
              .filter((_, index) => index % 3 === 0)
              .map((link, index) => (
                <line
                  key={`pulse-${index}`}
                  className="brain-link-pulse"
                  x1={link.from.x}
                  y1={link.from.y}
                  x2={link.to.x}
                  y2={link.to.y}
                  style={{ animationDelay: `${(index % 8) * 0.22}s` }}
                />
              ))}
          </g>
          <g>
            {graph.nodes.map((node) => {
              const radius = node.layer === 2 ? 4.6 : 3.4;
              return (
                <g key={node.id} className="brain-node-group">
                  <circle
                    className="brain-node-halo"
                    cx={node.x}
                    cy={node.y}
                    r={radius + 4}
                    style={{ animationDelay: `${(node.index % 7) * 0.25}s` }}
                  />
                  <circle
                    className="brain-node"
                    cx={node.x}
                    cy={node.y}
                    r={radius}
                    style={{ animationDelay: `${(node.index % 7) * 0.25}s` }}
                  />
                  <circle className="brain-node-core" cx={node.x} cy={node.y} r={1.3} />
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      <div className="brain-confidence">
        <div className="hud-row-between">
          <span className="hud-label">Confidence</span>
          <span className="hud-value">{mockBrain.confidence}%</span>
        </div>
        <ProgressBar value={mockBrain.confidence} label="AGI confidence" />
      </div>

      <div className="brain-modes">
        <span className="hud-label">Mode</span>
        <div className="brain-mode-dots" aria-label={`Active mode: ${mockBrain.activeMode}`}>
          {mockBrain.modes.map((mode) => (
            <span
              key={mode}
              className={`brain-mode-dot ${mode === mockBrain.activeMode ? 'is-active' : ''}`.trim()}
              title={mode}
              aria-label={`${mode} mode${mode === mockBrain.activeMode ? ', active' : ''}`}
            />
          ))}
        </div>
        <span className="brain-mode-name">{mockBrain.activeMode}</span>
      </div>
    </Panel>
  );
}
