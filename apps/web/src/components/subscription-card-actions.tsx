/**
 * Subscription card action menus.
 *
 * The card exposes the same actions from two entry points: the "More" dropdown
 * and the desktop right-click context menu. Both render one item list so the
 * two menus cannot drift apart.
 *
 * The items are composed inside the menu content element (not wrapped in their
 * own component) because the dropdown wrapper counts its direct
 * `DropdownMenuItem` children to size the mobile sheet.
 */
import type { ComponentType, ReactNode } from "react";
import { CalendarPlus, Copy, Eye, EyeOff, Pause, Pencil, Pin, PinOff, Play, RotateCw, Trash2 } from "lucide-react";
import { preloadRenewSubscriptionDialog } from "@/components/renew-subscription-dialog-loader";
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";

/** Minimal item contract shared by DropdownMenuItem and ContextMenuItem. */
type SubscriptionCardMenuItemProps = {
  className?: string;
  disabled?: boolean;
  onClick?: () => void;
  onSelect?: () => void;
  onPointerEnter?: () => void;
  onFocus?: () => void;
  onTouchStart?: () => void;
  children?: ReactNode;
};

type SubscriptionCardMenuPrimitives = {
  Item: ComponentType<SubscriptionCardMenuItemProps>;
  Separator: ComponentType<{ className?: string }>;
};

const DROPDOWN_MENU_PRIMITIVES: SubscriptionCardMenuPrimitives = { Item: DropdownMenuItem, Separator: DropdownMenuSeparator };
const CONTEXT_MENU_PRIMITIVES: SubscriptionCardMenuPrimitives = { Item: ContextMenuItem, Separator: ContextMenuSeparator };
const CARD_ACTION_MENU_CONTENT_CLASSNAME = "pointer-events-auto w-max min-w-40";
const CARD_ACTION_MENU_ITEM_CLASSNAME = "gap-2.5 px-2.5 py-2 text-sm whitespace-nowrap";
const CARD_ACTION_MENU_ICON_CLASSNAME = "h-4 w-4 shrink-0 text-muted-foreground";

/**
 * Each optional handler doubles as a visibility flag: the card passes a handler
 * only when the action applies to the current subscription and page.
 */
export interface SubscriptionCardActions {
  pinned: boolean;
  publicHidden: boolean;
  pausing: boolean;
  onViewDetails?: (() => void) | undefined;
  onEdit: () => void;
  onClone?: (() => void) | undefined;
  onAddToCalendar?: (() => void) | undefined;
  onRenew?: (() => void) | undefined;
  onPause?: (() => void) | undefined;
  onResume?: (() => void) | undefined;
  onTogglePinned?: (() => void) | undefined;
  onTogglePublicHidden?: (() => void) | undefined;
  onRequestDelete: () => void;
}

type SubscriptionCardActionMenuContentProps = SubscriptionCardActions & {
  /** Which menu hosts the items: the "More" dropdown or the desktop right-click menu. */
  kind: "dropdown" | "context";
  onCloseAutoFocus: (event: Event) => void;
};

/** Menu content for a subscription card; both entry points render exactly the same items. */
export function SubscriptionCardActionMenuContent({ kind, onCloseAutoFocus, ...actions }: SubscriptionCardActionMenuContentProps) {
  const { t } = useI18n();
  if (kind === "context") {
    return (
      <ContextMenuContent className={CARD_ACTION_MENU_CONTENT_CLASSNAME} onCloseAutoFocus={onCloseAutoFocus}>
        {renderSubscriptionCardActionItems(CONTEXT_MENU_PRIMITIVES, t, actions)}
      </ContextMenuContent>
    );
  }
  return (
    <DropdownMenuContent align="end" className={CARD_ACTION_MENU_CONTENT_CLASSNAME} onCloseAutoFocus={onCloseAutoFocus}>
      {renderSubscriptionCardActionItems(DROPDOWN_MENU_PRIMITIVES, t, actions)}
    </DropdownMenuContent>
  );
}

function renderSubscriptionCardActionItems(
  { Item, Separator }: SubscriptionCardMenuPrimitives,
  t: ReturnType<typeof useI18n>["t"],
  {
    pinned,
    publicHidden,
    pausing,
    onViewDetails,
    onEdit,
    onClone,
    onAddToCalendar,
    onRenew,
    onPause,
    onResume,
    onTogglePinned,
    onTogglePublicHidden,
    onRequestDelete,
  }: SubscriptionCardActions,
): ReactNode {
  return (
    <>
      {onViewDetails ? (
        <Item className={CARD_ACTION_MENU_ITEM_CLASSNAME} onClick={onViewDetails}>
          <Eye className={CARD_ACTION_MENU_ICON_CLASSNAME} />
          {t("subscription.viewDetailsMenuLabel")}
        </Item>
      ) : null}
      <Item className={CARD_ACTION_MENU_ITEM_CLASSNAME} onClick={onEdit}>
        <Pencil className={CARD_ACTION_MENU_ICON_CLASSNAME} />
        {t("common.edit")}
      </Item>
      {onClone ? (
        <Item className={CARD_ACTION_MENU_ITEM_CLASSNAME} onClick={onClone}>
          <Copy className={CARD_ACTION_MENU_ICON_CLASSNAME} />
          {t("subscription.copy")}
        </Item>
      ) : null}
      {onAddToCalendar ? (
        <Item className={CARD_ACTION_MENU_ITEM_CLASSNAME} onClick={onAddToCalendar}>
          <CalendarPlus className={CARD_ACTION_MENU_ICON_CLASSNAME} />
          {t("subscription.addToCalendar")}
        </Item>
      ) : null}
      {onRenew ? (
        <Item
          className={CARD_ACTION_MENU_ITEM_CLASSNAME}
          onPointerEnter={preloadRenewSubscriptionDialog}
          onFocus={preloadRenewSubscriptionDialog}
          onTouchStart={preloadRenewSubscriptionDialog}
          onClick={onRenew}
        >
          <RotateCw className={CARD_ACTION_MENU_ICON_CLASSNAME} />
          {t("subscription.renew")}
        </Item>
      ) : null}
      {onPause ? (
        <Item className={CARD_ACTION_MENU_ITEM_CLASSNAME} disabled={pausing} onSelect={onPause}>
          <Pause className={CARD_ACTION_MENU_ICON_CLASSNAME} />{t("subscription.pauseTitle")}
        </Item>
      ) : null}
      {onResume ? (
        <Item className={CARD_ACTION_MENU_ITEM_CLASSNAME} onSelect={onResume}>
          <Play className={CARD_ACTION_MENU_ICON_CLASSNAME} />{t("subscription.resumeMenu")}
        </Item>
      ) : null}
      {onTogglePinned ? (
        <Item className={CARD_ACTION_MENU_ITEM_CLASSNAME} onClick={onTogglePinned}>
          {pinned ? <PinOff className={CARD_ACTION_MENU_ICON_CLASSNAME} /> : <Pin className={CARD_ACTION_MENU_ICON_CLASSNAME} />}
          {pinned ? t("subscription.unpin") : t("subscription.pin")}
        </Item>
      ) : null}
      {onTogglePublicHidden ? (
        <Item className={CARD_ACTION_MENU_ITEM_CLASSNAME} onClick={onTogglePublicHidden}>
          {publicHidden ? <Eye className={CARD_ACTION_MENU_ICON_CLASSNAME} /> : <EyeOff className={CARD_ACTION_MENU_ICON_CLASSNAME} />}
          {publicHidden ? t("subscription.publicShow") : t("subscription.publicHide")}
        </Item>
      ) : null}
      <Separator />
      <Item
        onClick={onRequestDelete}
        className={cn(CARD_ACTION_MENU_ITEM_CLASSNAME, "text-destructive focus:bg-destructive/10 focus:text-destructive")}
      >
        <Trash2 className="h-4 w-4 shrink-0" />
        {t("common.delete")}
      </Item>
    </>
  );
}
