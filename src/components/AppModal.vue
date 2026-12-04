<template>
    <teleport to="body">
        <div class="modal-mask" @pointerdown.self="emit('close')">
            <div
                ref="panelRef"
                class="modal"
                :class="{ wide, 'is-compact': compact, 'is-dragging': dragging }"
                :style="{ transform: `translate(${offset.x}px, ${offset.y}px)` }"
                role="dialog"
                aria-modal="true"
                tabindex="-1"
            >
                <header
                    class="modal-head"
                    @pointerdown="onHeadPointerDown"
                    @pointermove="onHeadPointerMove"
                    @pointerup="onHeadPointerUp"
                    @pointercancel="onHeadPointerUp"
                >
                    <span class="modal-title">{{ title }}</span>
                    <button class="modal-close" :title="closeLabel" @click="emit('close')">×</button>
                </header>
                <div class="modal-body">
                    <slot />
                </div>
                <footer v-if="$slots.footer" class="modal-foot">
                    <slot name="footer" />
                </footer>
            </div>
        </div>
    </teleport>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';

defineProps({
    title: { type: String, default: '' },
    closeLabel: { type: String, default: 'Close' },
    wide: { type: Boolean, default: false },
    compact: { type: Boolean, default: false }
});

const emit = defineEmits(['close']);
const panelRef = ref(null);
// 拖动偏移（相对 flex 居中位置的位移），拖动边界限制在应用窗口内
const offset = ref({ x: 0, y: 0 });
const dragging = ref(false);
let drag = null;

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function onHeadPointerDown(event) {
    if (event.button !== 0) return;
    // 关闭按钮不参与拖动
    if (event.target && event.target.closest && event.target.closest('.modal-close')) return;
    const panel = panelRef.value;
    if (!panel) return;

    const rect = panel.getBoundingClientRect();
    drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        // 记录按下瞬间的可视位置，后续按指针位移累加，避免丢掉已有的拖动偏移
        startLeft: rect.left,
        startTop: rect.top,
        // 去掉已有位移后的位置即布局的居中位置，用于把可视位置换算回 transform 偏移
        baseLeft: rect.left - offset.value.x,
        baseTop: rect.top - offset.value.y,
        width: rect.width,
        height: rect.height
    };
    dragging.value = true;
    // 捕获指针，指针移出窗口或标题栏后仍能收到 move / up
    if (event.currentTarget.setPointerCapture) {
        event.currentTarget.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
}

function onHeadPointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const left = clamp(
        drag.startLeft + (event.clientX - drag.startX),
        0,
        Math.max(0, window.innerWidth - drag.width)
    );
    const top = clamp(
        drag.startTop + (event.clientY - drag.startY),
        0,
        Math.max(0, window.innerHeight - drag.height)
    );
    offset.value = { x: left - drag.baseLeft, y: top - drag.baseTop };
}

function onHeadPointerUp(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const head = event.currentTarget;
    if (head.hasPointerCapture && head.hasPointerCapture(event.pointerId)) {
        head.releasePointerCapture(event.pointerId);
    }
    drag = null;
    dragging.value = false;
}

/** 窗口尺寸变化后把弹层重新收进可视区域 */
function onWindowResize() {
    const panel = panelRef.value;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const baseLeft = rect.left - offset.value.x;
    const baseTop = rect.top - offset.value.y;
    const left = clamp(rect.left, 0, Math.max(0, window.innerWidth - rect.width));
    const top = clamp(rect.top, 0, Math.max(0, window.innerHeight - rect.height));
    offset.value = { x: left - baseLeft, y: top - baseTop };
}

function onKeydown(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    emit('close');
}

onMounted(() => {
    window.addEventListener('keydown', onKeydown, true);
    window.addEventListener('resize', onWindowResize);
    if (panelRef.value) panelRef.value.focus();
});

onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('resize', onWindowResize);
});
</script>

<style scoped>
.modal-mask {
    position: fixed;
    inset: 0;
    z-index: 200;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: var(--overlay);
}

.modal {
    display: flex;
    flex-direction: column;
    width: 640px;
    max-width: 100%;
    height: min(680px, 86vh);
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel-bg);
    color: var(--text);
    font-family: var(--dialog-font-family);
    font-size: var(--dialog-font-size);
    box-shadow: var(--dialog-shadow);
    outline: none;
    overflow: hidden;
}

.modal.wide {
    width: 872px;
}

.modal.is-compact {
    width: 500px;
    height: auto;
    max-height: min(560px, 86vh);
}

.modal-head {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 0 0 auto;
    height: 44px;
    padding: 0 8px 0 16px;
    border-bottom: 1px solid var(--border);
    background: var(--panel-head);
    cursor: move;
}

.modal.is-dragging {
    cursor: grabbing;
}

.modal.is-dragging .modal-head {
    cursor: grabbing;
}

.modal-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 1.08em;
    font-weight: 600;
}

.modal-close {
    flex: 0 0 auto;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 1.38em;
    line-height: 1.4;
    cursor: pointer;
}

.modal-close:hover {
    background: var(--hover-bg);
    color: var(--text);
}

.modal-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
}

.modal-foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    flex: 0 0 auto;
    padding: 10px 16px;
    border-top: 1px solid var(--border);
    background: var(--panel-head);
    color: var(--text-secondary);
    font-size: 0.92em;
}
</style>
