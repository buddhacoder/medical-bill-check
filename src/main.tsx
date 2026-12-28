import React from 'react';
import ReactDOM from 'react-dom/client';
import SiteRoot from './SiteRoot';
import './styles.css';
import './site.css';
import './phone.css';

const root = document.getElementById('root')!;
const app = <React.StrictMode><SiteRoot path={window.location.pathname} /></React.StrictMode>;
if (root.hasChildNodes()) ReactDOM.hydrateRoot(root, app);
else ReactDOM.createRoot(root).render(app);
