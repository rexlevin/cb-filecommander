import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import SettingsWindow from './components/SettingsWindow.vue';
import i18n from './i18n';
import { boot } from './bootstrap';
import { useSettingsStore } from './stores/settings';
import { usePanesStore } from './stores/panes';
import './style.css';

i18n.global.locale.value = boot.locale;

// 设置是独立 BrowserWindow：同一个入口按 hash 挂载不同根组件
const isSettingsWindow = window.location.hash.startsWith('#/settings');

const app = createApp(isSettingsWindow ? SettingsWindow : App);
const pinia = createPinia();
app.use(pinia);
app.use(i18n);

const settings = useSettingsStore();
settings.hydrate(boot);
settings.bindEvents();

if (!isSettingsWindow) {
    const panes = usePanesStore();
    panes.hydrate(boot.session);
}

app.mount('#app');
