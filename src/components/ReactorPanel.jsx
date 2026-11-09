import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { ArcReactor, createReactorPostFX } from '../ArcReactor';

export default function ReactorPanel({ speaking = false, small = false }) {
  const containerRef = useRef(null);
  const reactorRef = useRef(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let animationFrameId;
    let width = small ? 300 : container.clientWidth;
    let height = small ? 300 : container.clientHeight;

    // Scene setup
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(52, width / height, 0.1, 100);
    camera.position.z = 15;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    container.appendChild(renderer.domElement);

    // Post FX
    const postFX = createReactorPostFX(renderer, scene, camera, width, height);

    // Reactor
    const reactor = new ArcReactor({
      scale: small ? 0.5 : 0.8,
      quality: 'medium',
      mode: speaking ? 'speaking' : 'auto'
    });
    scene.add(reactor);
    reactorRef.current = reactor;

    const animate = () => {
      animationFrameId = requestAnimationFrame(animate);
      reactor.update(0.016, camera);
      postFX.composer.render();
    };
    animate();

    const handleResize = () => {
      if (!container) return;
      width = small ? 300 : container.clientWidth;
      height = small ? 300 : container.clientHeight;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
      postFX.resize(width, height);
    };

    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener('resize', handleResize);
      reactor.dispose();
      postFX.dispose();
      renderer.dispose();
      if (renderer.domElement && renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
    };
  }, [speaking, small]);

  return (
    <div className={small ? "reactor-container-small" : "reactor-section"} ref={containerRef}>
      {/* Nodes will be positioned absolutely in CSS */}
    </div>
  );
}
