import React from 'react';
import { createRoot } from 'react-dom/client';
import { AdminApp } from './AdminApp.jsx';
import './admin.css';

const root = document.getElementById('admin-root');

if (!root) throw new Error('Admin app root is missing.');

createRoot(root).render(
  <React.StrictMode>
    <AdminApp />
  </React.StrictMode>
);
