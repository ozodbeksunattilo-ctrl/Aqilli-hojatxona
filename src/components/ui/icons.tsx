/**
 * App icon set: Phosphor icons under the names the UI uses.
 * Feature icons are duotone (two-tone, crisp at any DPI); small UI glyphs
 * (close, chevrons, check, eye…) are bold so they stay sharp at 14–16 px.
 */
import * as P from '@phosphor-icons/react';
import { forwardRef, type ComponentType, type SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'ref'> & { strokeWidth?: number | string };
export type AppIcon = ComponentType<IconProps>;

function make(Icon: P.Icon, weight: P.IconWeight = 'duotone'): AppIcon {
  // strokeWidth is a lucide-era prop; Phosphor draws fills, so it is dropped.
  const C = forwardRef<SVGSVGElement, IconProps>(({ strokeWidth: _sw, ...rest }, ref) => (
    <Icon ref={ref} weight={weight} {...(rest as P.IconProps)} />
  ));
  C.displayName = Icon.displayName;
  return C as AppIcon;
}

// Feature icons (duotone)
export const Activity = make(P.Pulse);
export const AlertTriangle = make(P.WarningCircle);
export const ArrowLeftRight = make(P.ArrowsLeftRight);
export const BarChart3 = make(P.ChartBar);
export const Bell = make(P.BellRinging);
export const Bot = make(P.Robot);
export const Building2 = make(P.Buildings);
export const Cable = make(P.Plugs);
export const CreditCard = make(P.IdentificationCard);
export const CalendarCheck = make(P.CalendarCheck);
export const CalendarClock = make(P.CalendarDots);
export const CalendarDays = make(P.Calendar);
export const CalendarRange = make(P.CalendarBlank);
export const CheckCircle2 = make(P.CheckCircle);
export const Clock = make(P.Clock);
export const DatabaseBackup = make(P.Database);
export const FileText = make(P.FileText);
export const FlaskConical = make(P.Flask);
export const FolderOpen = make(P.FolderOpen);
export const History = make(P.ClockCounterClockwise);
export const Info = make(P.Info);
export const KeyRound = make(P.Key);
export const Languages = make(P.Translate);
export const LayoutDashboard = make(P.SquaresFour);
export const Lock = make(P.LockKey);
export const LogOut = make(P.SignOut, 'bold');
/** Restroom-style man / woman figures (same artwork as GenderFigure), used for men / women counts. */
function figure(gender: 'male' | 'female'): AppIcon {
  const C = forwardRef<SVGSVGElement, IconProps>(({ strokeWidth: _sw, className, ...rest }, ref) => (
    <svg ref={ref} viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true" className={className} {...rest}>
      <circle cx="12" cy="4.2" r="2.3" />
      {gender === 'male' ? (
        <>
          <rect x="9.1" y="7.4" width="5.8" height="8" rx="1.9" />
          <rect x="9.7" y="13" width="1.9" height="8.4" rx="0.95" />
          <rect x="12.4" y="13" width="1.9" height="8.4" rx="0.95" />
        </>
      ) : (
        <>
          <path d="M10.4 7.4h3.2a1.6 1.6 0 0 1 1.54 1.16L17.2 15.6H6.8l2.06-7.04A1.6 1.6 0 0 1 10.4 7.4Z" />
          <rect x="10" y="14.6" width="1.8" height="6.8" rx="0.9" />
          <rect x="12.2" y="14.6" width="1.8" height="6.8" rx="0.9" />
        </>
      )}
    </svg>
  ));
  C.displayName = gender === 'male' ? 'Man' : 'Woman';
  return C as AppIcon;
}

export const Mars = figure('male');
export const Monitor = make(P.Monitor);
export const MonitorCog = make(P.Desktop);
export const Moon = make(P.MoonStars);
export const Palette = make(P.Palette);
export const Play = make(P.Play, 'fill');
export const Power = make(P.Power, 'bold');
export const Printer = make(P.Printer);
export const Radio = make(P.Broadcast);
export const RadioTower = make(P.CellTower);
export const ScrollText = make(P.Scroll);
export const Send = make(P.PaperPlaneTilt);
export const Settings = make(P.GearSix);
export const SettingsIcon = Settings;
export const ShieldCheck = make(P.ShieldCheck);
export const ShieldOff = make(P.ShieldSlash);
export const Square = make(P.Stop, 'fill');
export const Sun = make(P.SunDim);
export const Timer = make(P.Timer);
export const TrendingUp = make(P.TrendUp, 'bold');
export const Trophy = make(P.Trophy);
export const Usb = make(P.Usb);
export const User = make(P.User);
export const UserCheck = make(P.UserCheck);
export const UserPlus = make(P.UserPlus);
export const Users = make(P.UsersThree);
export const Venus = figure('female');
export const Wifi = make(P.WifiHigh, 'bold');
export const WifiOff = make(P.WifiSlash, 'bold');
export const Wrench = make(P.Wrench);
export const Zap = make(P.Lightning);

// Small UI glyphs (bold)
export const ArrowRight = make(P.ArrowRight, 'bold');
export const Check = make(P.Check, 'bold');
export const ChevronDown = make(P.CaretDown, 'bold');
export const ChevronLeft = make(P.CaretLeft, 'bold');
export const ChevronRight = make(P.CaretRight, 'bold');
export const Copy = make(P.Copy, 'bold');
export const Download = make(P.DownloadSimple, 'bold');
export const Eye = make(P.Eye, 'bold');
export const EyeOff = make(P.EyeSlash, 'bold');
export const FilterX = make(P.FunnelSimpleX, 'bold');
export const Menu = make(P.List, 'bold');
export const MoreHorizontal = make(P.DotsThree, 'bold');
export const Pencil = make(P.PencilSimple, 'bold');
export const RefreshCw = make(P.ArrowsClockwise, 'bold');
export const X = make(P.X, 'bold');
