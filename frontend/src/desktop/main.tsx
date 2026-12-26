import { createRoot } from 'react-dom/client';
import DesktopApp from './DesktopApp';
import { createDesktopBridge, installDesktopTransport } from './desktopBridge';
import '../theme.css';
import './desktop.css';
import '../date-picker.css';
import '../interactions.css';
import '../wheel-motion.css';
import './desktop-motion.css';

const bridge = createDesktopBridge();
installDesktopTransport(bridge);
createRoot(document.getElementById('root')!).render(<DesktopApp bridge={bridge}/>);
