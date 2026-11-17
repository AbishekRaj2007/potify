/**
 * @format
 */

import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

// Loading the catalog uses the network: answer as if offline, so the app shows its "could not reach" state.
beforeAll(() => {
  global.fetch = jest.fn(async () => {
    throw new Error('offline in tests');
  }) as unknown as typeof fetch;
});

test('renders the shell with the five tabs of the web app', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  const labels = tree?.root
    .findAll((n) => n.props.accessibilityRole === 'tab')
    .map((n) => n.props.accessibilityLabel);
  expect([...new Set(labels)]).toEqual(['Home', 'Search', 'My music', 'Nearby', 'Settings']);
  // Unmount inside act so the list's pending updates finish before the test ends.
  await ReactTestRenderer.act(async () => tree?.unmount());
});
