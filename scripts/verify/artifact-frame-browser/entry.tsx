// T3-7 browser proof harness: the real ArtifactPanel (the one the web and phone UI ship), mounted alone.
// ?mobile=1 renders it inside the phone UI context, as MobileApp does.
import { createRoot } from 'react-dom/client';
import { ArtifactPanel } from '../../../src/components/ArtifactPanel';
import { MobileUIContext } from '../../../src/mobileUIContext';
import '../../../src/index.css';

const mobile = new URLSearchParams(location.search).get('mobile') === '1';
createRoot(document.getElementById('root')!).render(
  <MobileUIContext.Provider value={mobile}>
    <div style={{ height: '100vh' }}>
      <ArtifactPanel paneId="p1" name="proof.html" />
    </div>
  </MobileUIContext.Provider>
);
