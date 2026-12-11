import { defineBackground } from 'wxt/utils/define-background';
import { startExtension } from '../background';

export default defineBackground({
  type: 'module',
  main() {
    startExtension();
  },
});
