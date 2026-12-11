<script lang="ts" module>
  let counter = 0;
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../lib/i18n.svelte.js';

  let {
    text,
    help = false,
    children,
  }: {
    /** The help text; empty leaves the control as it is, with no tip. */
    text: string | undefined;
    /**
     * Draws a "?" beside the control on a touch screen, where a long press is not discoverable.
     * Left off in the dense places (table rows, chips), where a second target would crowd the line.
     */
    help?: boolean;
    /** The control; it sets the id it is given as its `aria-describedby`, which ties it to the tip. */
    children: Snippet<[string | undefined]>;
  } = $props();

  counter += 1;
  const id = `tip-${counter}`;
  const HOVER_DELAY = 400;
  const LONG_PRESS = 500;
  const TOUCH_LINGER = 4000;
  const GAP = 8;
  const MARGIN = 8;

  let host: HTMLElement | undefined = $state();
  let bubble: HTMLElement | undefined = $state();
  let helper: HTMLElement | undefined = $state();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let opened = false;
  // A long press ends in a click on the button: the one that follows is not an action.
  let swallowClick = false;
  let helpOpen = $state(false);

  /**
   * The bubble lives in `<body>`, not beside the control: a cell or a row then keeps the text it
   * had (a test, a copy or a screen reader reading the row hears no help in the middle of it), and
   * `aria-describedby` still finds it by its id.
   */
  function inBody(node: HTMLElement): { destroy: () => void } {
    document.body.appendChild(node);
    return {
      destroy: () => {
        node.remove();
      },
    };
  }

  function place(): void {
    if (!host || !bubble) {
      return;
    }
    const anchor = host.getBoundingClientRect();
    const box = bubble.getBoundingClientRect();
    const left = Math.min(
      Math.max(MARGIN, anchor.left + anchor.width / 2 - box.width / 2),
      Math.max(MARGIN, window.innerWidth - box.width - MARGIN),
    );
    const below = anchor.bottom + GAP;
    const top =
      below + box.height + MARGIN > window.innerHeight && anchor.top - GAP - box.height >= MARGIN
        ? anchor.top - GAP - box.height
        : below;
    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
  }

  function show(): void {
    clearTimeout(timer);
    if (opened || !bubble || !text) {
      return;
    }
    opened = true;
    bubble.showPopover();
    place();
  }

  function hide(): void {
    clearTimeout(timer);
    if (opened && bubble) {
      opened = false;
      helpOpen = false;
      bubble.hidePopover();
    }
  }

  /** The "?" opens the tip for good (no linger): a second tap or a tap elsewhere closes it. */
  function toggleHelp(): void {
    if (helpOpen) {
      hide();
      return;
    }
    show();
    helpOpen = opened;
  }

  // Listens only while the "?" has a tip open, so a page full of tips holds no listener at rest.
  $effect(() => {
    if (!helpOpen) {
      return;
    }
    const close = (event: PointerEvent): void => {
      if (!(event.target instanceof Node && helper?.contains(event.target))) {
        hide();
      }
    };
    window.addEventListener('pointerdown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
    };
  });

  function later(delay: number, action: () => void): void {
    clearTimeout(timer);
    timer = setTimeout(action, delay);
  }

  function onPointerEnter(event: PointerEvent): void {
    if (event.pointerType === 'mouse') {
      later(HOVER_DELAY, show);
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse') {
      // Pressing is acting: the tip has said what it had to.
      hide();
      return;
    }
    later(LONG_PRESS, () => {
      show();
      swallowClick = true;
      later(TOUCH_LINGER, hide);
    });
  }

  function onPointerEnd(event: PointerEvent): void {
    if (event.pointerType !== 'mouse' && !opened) {
      clearTimeout(timer);
    }
  }

  function onClick(event: MouseEvent): void {
    if (swallowClick) {
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && opened) {
      // Closes the tip and leaves a dialog around it, if any, open.
      event.stopPropagation();
      hide();
    }
  }
</script>

<!--
  One unit: the "?" is a badge on the control's top-right corner, out of the flow, so it can neither
  wander off nor wrap onto another line away from its button.
-->
<span class="tip-unit">
  <!-- The wrapper listens because a disabled button sends no event of its own. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <span
    bind:this={host}
    class="tip-host"
    onpointerenter={onPointerEnter}
    onpointerleave={hide}
    onpointerdown={onPointerDown}
    onpointerup={onPointerEnd}
    onpointercancel={onPointerEnd}
    onfocusin={show}
    onfocusout={hide}
    onkeydown={onKeydown}
    oncontextmenu={(event) => {
      if (opened) {
        event.preventDefault();
      }
    }}
    onclickcapture={onClick}
  >
    {@render children(text ? id : undefined)}
    {#if text}
      <span use:inBody bind:this={bubble} {id} class="tip" role="tooltip" popover="manual">
        {text}
      </span>
    {/if}
  </span>
  {#if help && text}
    <!--
    A sibling of the host, not inside it: a tap on it must not reach the long press nor the focus
    handlers of the control. It carries no `aria-describedby`: the control already has the tip.
  -->
    <button
      bind:this={helper}
      type="button"
      class="tip-help"
      aria-label={t('web.tip.help')}
      aria-expanded={helpOpen}
      aria-controls={id}
      onclick={toggleHelp}
    >
      ?
    </button>
  {/if}
</span>

<style>
  .tip-unit {
    position: relative;
    display: inline-flex;
  }

  .tip-host {
    display: inline-flex;
  }

  /* Off for a mouse or a keyboard: hover and focus already open the tip (`display: none` also
     keeps it out of the accessibility tree there). */
  .tip-help {
    display: none;
  }

  @media (pointer: coarse) {
    /* A badge on the control's top-right corner, drawn above it and half outside: where the two
       overlap, a tap is the badge's. */
    .tip-help {
      display: flex;
      align-items: center;
      justify-content: center;
      position: absolute;
      z-index: 1;
      top: -12px;
      right: -12px;
      width: 28px;
      height: 28px;
      padding: 0;
      border: 1px solid var(--border-strong);
      border-radius: 50%;
      background: var(--surface-2);
      color: var(--text);
      font-size: 15px;
      font-weight: 700;
      line-height: 1;
      cursor: pointer;
    }

    /* A 44 px target around the 28 px badge. */
    .tip-help::after {
      content: '';
      position: absolute;
      inset: -8px;
    }
  }

  .tip {
    /* In the top layer, so no ancestor clips it; placed in the viewport by `place`. */
    position: fixed;
    inset: auto;
    margin: 0;
    max-width: min(320px, calc(100vw - 16px));
    padding: 8px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text);
    font-size: 13px;
    line-height: 1.4;
    box-shadow: 0 4px 16px rgb(0 0 0 / 25%);
    pointer-events: none;
  }
</style>
