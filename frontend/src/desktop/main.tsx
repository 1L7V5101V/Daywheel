import { createRoot } from 'react-dom/client';
import DesktopApp from './DesktopApp';
import { createDesktopBridge, installDesktopTransport } from './desktopBridge';
import './desktop.css';

const bridge = createDesktopBridge();
installDesktopTransport(bridge);
createRoot(document.getElementById('root')!).render(<DesktopApp bridge={bridge}/>);
