import { BAKED_UI_MANIFEST } from '../../../common/items/baked-ui-meta.ts'
import type {
  CursorItemGridPlacement,
  InventoryTxtBodySlotKey,
  InventoryTxtRow,
  InventoryTxtSlotRect,
} from './inventory-types.ts'
import type { D2FontRenderer } from '../font.ts'
import type { EquipSlotId, GridPlacement, UiInventoryItem } from '../../../common/items/inventory-model.ts'
import { resolveItemSpriteRect, type ResolvableItem } from '../../../common/items/item-sprite-resolver.ts'
import { requireTbl } from '../../i18n/lang.ts'

/**
 * Ground Truth (`data\global\excel\inventory.txt` from Diablo II v1.13c `patch_d2.mpq`):
 * All 32 canonical panel layout definitions (640x480 base rows + 800x600 `*2` rows).
 */
export const RAW_INVENTORY_TXT = [
  'class\tinvLeft\tinvRight\tinvTop\tinvBottom\tgridX\tgridY\tgridLeft\tgridRight\tgridTop\tgridBottom\tgridBoxWidth\tgridBoxHeight\trArmLeft\trArmRight\trArmTop\trArmBottom\trArmWidth\trArmHeight\ttorsoLeft\ttorsoRight\ttorsoTop\ttorsoBottom\ttorsoWidth\ttorsoHeight\tlArmLeft\tlArmRight\tlArmTop\tlArmBottom\tlArmWidth\tlArmHeight\theadLeft\theadRight\theadTop\theadBottom\theadWidth\theadHeight\tneckLeft\tneckRight\tneckTop\tneckBottom\tneckWidth\tneckHeight\trHandLeft\trHandRight\trHandTop\trHandBottom\trHandWidth\trHandHeight\tlHandLeft\tlHandRight\tlHandTop\tlHandBottom\tlHandWidth\tlHandHeight\tbeltLeft\tbeltRight\tbeltTop\tbeltBottom\tbeltWidth\tbeltHeight\tfeetLeft\tfeetRight\tfeetTop\tfeetBottom\tfeetWidth\tfeetHeight\tglovesLeft\tglovesRight\tglovesTop\tglovesBottom\tglovesWidth\tglovesHeight',
  'Amazon\t320\t640\t0\t441\t10\t4\t339\t626\t257\t370\t29\t29\t340\t396\t46\t159\t55\t112\t455\t512\t76\t162\t56\t82\t570\t627\t46\t159\t55\t112\t455\t510\t7\t61\t54\t51\t529\t556\t35\t62\t23\t24\t413\t440\t180\t208\t23\t24\t527\t556\t180\t208\t23\t24\t455\t511\t179\t206\t52\t25\t571\t628\t180\t236\t54\t52\t340\t396\t180\t236\t54\t53',
  'Sorceress\t320\t640\t0\t441\t10\t4\t339\t626\t257\t370\t29\t29\t340\t396\t46\t159\t55\t112\t455\t512\t76\t162\t56\t82\t570\t627\t46\t159\t55\t112\t455\t510\t7\t61\t54\t51\t529\t556\t35\t62\t23\t24\t413\t440\t180\t208\t23\t24\t527\t556\t180\t208\t23\t24\t455\t511\t179\t206\t52\t25\t571\t628\t180\t236\t54\t52\t340\t396\t180\t236\t54\t53',
  'Necromancer\t320\t640\t0\t441\t10\t4\t339\t626\t257\t370\t29\t29\t340\t396\t46\t159\t55\t112\t455\t512\t76\t162\t56\t82\t570\t627\t46\t159\t55\t112\t455\t510\t7\t61\t54\t51\t529\t556\t35\t62\t23\t24\t413\t440\t180\t208\t23\t24\t527\t556\t180\t208\t23\t24\t455\t511\t179\t206\t52\t25\t571\t628\t180\t236\t54\t52\t340\t396\t180\t236\t54\t53',
  'Paladin\t320\t640\t0\t441\t10\t4\t339\t626\t257\t370\t29\t29\t340\t396\t46\t159\t55\t112\t455\t512\t76\t162\t56\t82\t570\t627\t46\t159\t55\t112\t455\t510\t7\t61\t54\t51\t529\t556\t35\t62\t23\t24\t413\t440\t180\t208\t23\t24\t527\t556\t180\t208\t23\t24\t455\t511\t179\t206\t52\t25\t571\t628\t180\t236\t54\t52\t340\t396\t180\t236\t54\t53',
  'Barbarian\t320\t640\t0\t441\t10\t4\t339\t626\t257\t370\t29\t29\t340\t396\t46\t159\t55\t112\t455\t512\t76\t162\t56\t82\t570\t627\t46\t159\t55\t112\t455\t510\t7\t61\t54\t51\t529\t556\t35\t62\t23\t24\t413\t440\t180\t208\t23\t24\t527\t556\t180\t208\t23\t24\t455\t511\t179\t206\t52\t25\t571\t628\t180\t236\t54\t52\t340\t396\t180\t236\t54\t53',
  'Monster\t0\t320\t0\t441\t10\t10\t19\t306\t82\t370\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Trade Page 1\t0\t320\t0\t441\t10\t4\t19\t306\t12\t127\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Trade Page 2\t0\t320\t0\t441\t10\t4\t19\t306\t223\t338\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Bank Page 1\t0\t320\t0\t441\t6\t4\t74\t249\t143\t258\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Transmogrify Box Page 1\t0\t320\t0\t441\t3\t4\t116\t202\t139\t254\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Guild Vault Page 1\t0\t320\t0\t441\t8\t8\t46\t279\t88\t321\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Trophy Case Page 1\t0\t320\t0\t441\t2\t2\t111\t216\t141\t254\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Big Bank Page 1\t0\t320\t0\t441\t6\t8\t74\t249\t82\t315\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Hireling\t0\t320\t0\t441\t0\t0\t-1\t-1\t-1\t-1\t29\t29\t20\t75\t47\t159\t55\t112\t133\t189\t77\t159\t56\t82\t251\t306\t47\t159\t55\t112\t135\t189\t8\t59\t54\t51\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1',
  'Druid\t320\t640\t0\t441\t10\t4\t339\t626\t257\t370\t29\t29\t340\t396\t46\t159\t55\t112\t455\t512\t76\t162\t56\t82\t570\t627\t46\t159\t55\t112\t455\t510\t7\t61\t54\t51\t529\t556\t35\t62\t23\t24\t413\t440\t180\t208\t23\t24\t527\t556\t180\t208\t23\t24\t455\t511\t179\t206\t52\t25\t571\t628\t180\t236\t54\t52\t340\t396\t180\t236\t54\t53',
  'Assassin\t320\t640\t0\t441\t10\t4\t339\t626\t257\t370\t29\t29\t340\t396\t46\t159\t55\t112\t455\t512\t76\t162\t56\t82\t570\t627\t46\t159\t55\t112\t455\t510\t7\t61\t54\t51\t529\t556\t35\t62\t23\t24\t413\t440\t180\t208\t23\t24\t527\t556\t180\t208\t23\t24\t455\t511\t179\t206\t52\t25\t571\t628\t180\t236\t54\t52\t340\t396\t180\t236\t54\t53',
  'Amazon2\t400\t720\t60\t501\t10\t4\t419\t706\t315\t429\t29\t29\t420\t475\t107\t219\t55\t112\t533\t589\t137\t219\t56\t82\t651\t706\t107\t219\t55\t112\t535\t589\t68\t119\t54\t51\t609\t632\t95\t119\t23\t24\t495\t518\t240\t264\t23\t24\t609\t632\t240\t264\t23\t24\t536\t588\t239\t264\t52\t25\t652\t706\t242\t294\t54\t52\t421\t475\t241\t294\t54\t53',
  'Sorceress2\t400\t720\t60\t501\t10\t4\t419\t706\t315\t429\t29\t29\t420\t475\t107\t219\t55\t112\t533\t589\t137\t219\t56\t82\t651\t706\t107\t219\t55\t112\t535\t589\t68\t119\t54\t51\t609\t632\t95\t119\t23\t24\t495\t518\t240\t264\t23\t24\t609\t632\t240\t264\t23\t24\t536\t588\t239\t264\t52\t25\t652\t706\t242\t294\t54\t52\t421\t475\t241\t294\t54\t53',
  'Necromancer2\t400\t720\t60\t501\t10\t4\t419\t706\t315\t429\t29\t29\t420\t475\t107\t219\t55\t112\t533\t589\t137\t219\t56\t82\t651\t706\t107\t219\t55\t112\t535\t589\t68\t119\t54\t51\t609\t632\t95\t119\t23\t24\t495\t518\t240\t264\t23\t24\t609\t632\t240\t264\t23\t24\t536\t588\t239\t264\t52\t25\t652\t706\t242\t294\t54\t52\t421\t475\t241\t294\t54\t53',
  'Paladin2\t400\t720\t60\t501\t10\t4\t419\t706\t315\t429\t29\t29\t420\t475\t107\t219\t55\t112\t533\t589\t137\t219\t56\t82\t651\t706\t107\t219\t55\t112\t535\t589\t68\t119\t54\t51\t609\t632\t95\t119\t23\t24\t495\t518\t240\t264\t23\t24\t609\t632\t240\t264\t23\t24\t536\t588\t239\t264\t52\t25\t652\t706\t242\t294\t54\t52\t421\t475\t241\t294\t54\t53',
  'Barbarian2\t400\t720\t60\t501\t10\t4\t419\t706\t315\t429\t29\t29\t420\t475\t107\t219\t55\t112\t533\t589\t137\t219\t56\t82\t651\t706\t107\t219\t55\t112\t535\t589\t68\t119\t54\t51\t609\t632\t95\t119\t23\t24\t495\t518\t240\t264\t23\t24\t609\t632\t240\t264\t23\t24\t536\t588\t239\t264\t52\t25\t652\t706\t242\t294\t54\t52\t421\t475\t241\t294\t54\t53',
  'Monster2\t80\t400\t60\t501\t10\t10\t99\t386\t142\t430\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Trade Page 1-2\t80\t400\t60\t501\t10\t4\t99\t386\t72\t187\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Trade Page 2-2\t80\t400\t60\t501\t10\t4\t99\t386\t283\t398\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Bank Page 1-2\t80\t400\t60\t501\t6\t4\t154\t329\t203\t318\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Transmogrify Box Page 1-2\t80\t400\t60\t501\t3\t4\t196\t282\t199\t314\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Guild Vault Page 1-2\t80\t400\t60\t501\t8\t8\t126\t359\t148\t381\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Trophy Case Page 1-2\t80\t400\t60\t501\t2\t2\t191\t296\t201\t314\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Big Bank Page 1-2\t80\t400\t60\t501\t6\t8\t153\t325\t143\t373\t29\t29\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t56\t82\t-1\t-1\t-1\t-1\t55\t112\t-1\t-1\t-1\t-1\t54\t51\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t23\t24\t-1\t-1\t-1\t-1\t52\t25\t-1\t-1\t-1\t-1\t54\t52\t-1\t-1\t-1\t-1\t54\t53',
  'Hireling2\t80\t400\t60\t501\t0\t0\t-1\t-1\t-1\t-1\t29\t29\t100\t155\t107\t219\t55\t112\t213\t269\t137\t219\t56\t82\t331\t386\t107\t219\t55\t112\t215\t269\t68\t119\t54\t51\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1\t-1',
  'Druid2\t400\t720\t60\t501\t10\t4\t419\t706\t315\t429\t29\t29\t420\t475\t107\t219\t55\t112\t533\t589\t137\t219\t56\t82\t651\t706\t107\t219\t55\t112\t535\t589\t68\t119\t54\t51\t609\t632\t95\t119\t23\t24\t495\t518\t240\t264\t23\t24\t609\t632\t240\t264\t23\t24\t536\t588\t239\t264\t52\t25\t652\t706\t242\t294\t54\t52\t421\t475\t241\t294\t54\t53',
  'Assassin2\t400\t720\t60\t501\t10\t4\t419\t706\t315\t429\t29\t29\t420\t475\t107\t219\t55\t112\t533\t589\t137\t219\t56\t82\t651\t706\t107\t219\t55\t112\t535\t589\t68\t119\t54\t51\t609\t632\t95\t119\t23\t24\t495\t518\t240\t264\t23\t24\t609\t632\t240\t264\t23\t24\t536\t588\t239\t264\t52\t25\t652\t706\t242\t294\t54\t52\t421\t475\t241\t294\t54\t53',
].join('\n')

const INVENTORY_TXT_BODY_SLOT_KEYS: readonly InventoryTxtBodySlotKey[] = [
  'rArm',
  'torso',
  'lArm',
  'head',
  'neck',
  'rHand',
  'lHand',
  'belt',
  'feet',
  'gloves',
]

export function parseInventoryTxt(tsv: string): readonly InventoryTxtRow[] {
  const lines = tsv
    .split(/\r?\n/)
    .map(l => l.trimEnd())
    .filter(l => l.length > 0)
  if (lines.length < 2) {
    throw new Error('[inventory] Invalid inventory.txt: missing header or data rows')
  }
  const headers = lines[0]!.split('\t')
  const colIndex = new Map<string, number>()
  headers.forEach((h, i) => colIndex.set(h.trim(), i))

  const num = (cols: string[], name: string): number => {
    const idx = colIndex.get(name)
    if (idx === undefined) {
      throw new Error(`[inventory] Missing column "${name}" in inventory.txt`)
    }
    const val = Number(cols[idx])
    if (!Number.isFinite(val)) {
      throw new Error(`[inventory] Invalid numeric value "${cols[idx]}" for column "${name}" in inventory.txt`)
    }
    return val
  }

  const rows: InventoryTxtRow[] = []
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]!.split('\t')
    const className = (cols[colIndex.get('class') ?? 0] ?? '').trim()
    if (!className || className.toLowerCase() === 'expansion') continue

    const invLeft = num(cols, 'invLeft')
    const invRight = num(cols, 'invRight')
    const invTop = num(cols, 'invTop')
    const invBottom = num(cols, 'invBottom')

    const slots = {} as Record<InventoryTxtBodySlotKey, InventoryTxtSlotRect>
    for (const key of INVENTORY_TXT_BODY_SLOT_KEYS) {
      slots[key] = {
        left: num(cols, `${key}Left`),
        right: num(cols, `${key}Right`),
        top: num(cols, `${key}Top`),
        bottom: num(cols, `${key}Bottom`),
        width: num(cols, `${key}Width`),
        height: num(cols, `${key}Height`),
      }
    }

    rows.push({
      class: className,
      invLeft,
      invRight,
      invTop,
      invBottom,
      invWidth: invRight - invLeft,
      invHeight: invBottom - invTop,
      gridX: num(cols, 'gridX'),
      gridY: num(cols, 'gridY'),
      gridLeft: num(cols, 'gridLeft'),
      gridRight: num(cols, 'gridRight'),
      gridTop: num(cols, 'gridTop'),
      gridBottom: num(cols, 'gridBottom'),
      gridBoxWidth: num(cols, 'gridBoxWidth'),
      gridBoxHeight: num(cols, 'gridBoxHeight'),
      slots,
    })
  }
  return rows
}

export const INVENTORY_TXT_LAYOUTS: readonly InventoryTxtRow[] = parseInventoryTxt(RAW_INVENTORY_TXT)

export const INVENTORY_TXT_BY_CLASS: ReadonlyMap<string, InventoryTxtRow> = new Map(
  INVENTORY_TXT_LAYOUTS.map(r => [r.class, r]),
)

const CLASS_CODE_TO_INVENTORY_TXT_NAME: Readonly<Record<string, string>> = {
  ama: 'Amazon',
  sor: 'Sorceress',
  nec: 'Necromancer',
  pal: 'Paladin',
  bar: 'Barbarian',
  dru: 'Druid',
  ass: 'Assassin',
}

/**
 * Looks up a canonical `inventory.txt` layout row by class code (`ama..ass`),
 * class name (`Amazon..Assassin`), or panel name (`Big Bank Page 1`, `Hireling`, etc.)
 * and resolution (`0` = 640x480, `1` = 800x600 `*2` / `*-2` rows).
 * Fails fast if the requested layout does not exist.
 */
export function getInventoryLayout(classOrPanelName: string, resolution: 0 | 1 = 1): InventoryTxtRow {
  const trimmed = classOrPanelName.trim()
  const baseName = CLASS_CODE_TO_INVENTORY_TXT_NAME[trimmed.toLowerCase()] ?? trimmed
  if (resolution === 1) {
    if (baseName.endsWith('2') && INVENTORY_TXT_BY_CLASS.has(baseName)) {
      return INVENTORY_TXT_BY_CLASS.get(baseName)!
    }
    const candidate2 = `${baseName}2`
    if (INVENTORY_TXT_BY_CLASS.has(candidate2)) {
      return INVENTORY_TXT_BY_CLASS.get(candidate2)!
    }
    const candidateDash2 = `${baseName}-2`
    if (INVENTORY_TXT_BY_CLASS.has(candidateDash2)) {
      return INVENTORY_TXT_BY_CLASS.get(candidateDash2)!
    }
  }
  const exact = INVENTORY_TXT_BY_CLASS.get(baseName)
  if (!exact) {
    throw new Error(`[inventory] Unknown inventory.txt layout "${classOrPanelName}" (resolution=${resolution})`)
  }
  return exact
}

const DEFAULT_INV_LAYOUT_800 = getInventoryLayout('Amazon2', 1)

export const INV_PANEL_ORIGIN = {
  x: DEFAULT_INV_LAYOUT_800.invLeft,
  y: DEFAULT_INV_LAYOUT_800.invTop,
  width: DEFAULT_INV_LAYOUT_800.invWidth,
  height: DEFAULT_INV_LAYOUT_800.invHeight,
} as const

export const INV_GRID_ORIGIN = {
  x: DEFAULT_INV_LAYOUT_800.gridLeft,
  y: DEFAULT_INV_LAYOUT_800.gridTop,
  cols: DEFAULT_INV_LAYOUT_800.gridX,
  rows: DEFAULT_INV_LAYOUT_800.gridY,
  cellPx: DEFAULT_INV_LAYOUT_800.gridBoxWidth,
} as const

export const EQUIP_SLOTS_LAYOUT: Readonly<
  Record<EquipSlotId, { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly label: string }>
> = {
  helm: {
    x: DEFAULT_INV_LAYOUT_800.slots.head.left,
    y: DEFAULT_INV_LAYOUT_800.slots.head.top,
    w: DEFAULT_INV_LAYOUT_800.slots.head.width,
    h: DEFAULT_INV_LAYOUT_800.slots.head.height,
    label: '头盔',
  },
  amulet: {
    x: DEFAULT_INV_LAYOUT_800.slots.neck.left,
    y: DEFAULT_INV_LAYOUT_800.slots.neck.top,
    w: DEFAULT_INV_LAYOUT_800.slots.neck.width,
    h: DEFAULT_INV_LAYOUT_800.slots.neck.height,
    label: '项链',
  },
  weapon1: {
    x: DEFAULT_INV_LAYOUT_800.slots.rArm.left,
    y: DEFAULT_INV_LAYOUT_800.slots.rArm.top,
    w: DEFAULT_INV_LAYOUT_800.slots.rArm.width,
    h: DEFAULT_INV_LAYOUT_800.slots.rArm.height,
    label: '主手武器',
  },
  armor: {
    x: DEFAULT_INV_LAYOUT_800.slots.torso.left,
    y: DEFAULT_INV_LAYOUT_800.slots.torso.top,
    w: DEFAULT_INV_LAYOUT_800.slots.torso.width,
    h: DEFAULT_INV_LAYOUT_800.slots.torso.height,
    label: '护甲',
  },
  weapon2: {
    x: DEFAULT_INV_LAYOUT_800.slots.lArm.left,
    y: DEFAULT_INV_LAYOUT_800.slots.lArm.top,
    w: DEFAULT_INV_LAYOUT_800.slots.lArm.width,
    h: DEFAULT_INV_LAYOUT_800.slots.lArm.height,
    label: '副手/盾牌',
  },
  gloves: {
    x: DEFAULT_INV_LAYOUT_800.slots.gloves.left,
    y: DEFAULT_INV_LAYOUT_800.slots.gloves.top,
    w: DEFAULT_INV_LAYOUT_800.slots.gloves.width,
    h: DEFAULT_INV_LAYOUT_800.slots.gloves.height,
    label: '手套',
  },
  ring1: {
    x: DEFAULT_INV_LAYOUT_800.slots.rHand.left,
    y: DEFAULT_INV_LAYOUT_800.slots.rHand.top,
    w: DEFAULT_INV_LAYOUT_800.slots.rHand.width,
    h: DEFAULT_INV_LAYOUT_800.slots.rHand.height,
    label: '左戒指',
  },
  belt: {
    x: DEFAULT_INV_LAYOUT_800.slots.belt.left,
    y: DEFAULT_INV_LAYOUT_800.slots.belt.top,
    w: DEFAULT_INV_LAYOUT_800.slots.belt.width,
    h: DEFAULT_INV_LAYOUT_800.slots.belt.height,
    label: '腰带',
  },
  ring2: {
    x: DEFAULT_INV_LAYOUT_800.slots.lHand.left,
    y: DEFAULT_INV_LAYOUT_800.slots.lHand.top,
    w: DEFAULT_INV_LAYOUT_800.slots.lHand.width,
    h: DEFAULT_INV_LAYOUT_800.slots.lHand.height,
    label: '右戒指',
  },
  boots: {
    x: DEFAULT_INV_LAYOUT_800.slots.feet.left,
    y: DEFAULT_INV_LAYOUT_800.slots.feet.top,
    w: DEFAULT_INV_LAYOUT_800.slots.feet.width,
    h: DEFAULT_INV_LAYOUT_800.slots.feet.height,
    label: '靴子',
  },
}

export const EQUIP_SLOTS_ENTRIES = Object.entries(EQUIP_SLOTS_LAYOUT) as [
  EquipSlotId,
  (typeof EQUIP_SLOTS_LAYOUT)[EquipSlotId],
][]

export const EQUIP_SLOTS_KEYS = Object.keys(EQUIP_SLOTS_LAYOUT) as EquipSlotId[]

export function hasAnyOwnKey(obj: Record<string, unknown>): boolean {
  for (const k in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) return true
  }
  return false
}

/**
 * Ground Truth (`Panel\invchar6Tab.dc6` frames 0 & 1, 62x22 px each, drawn at `ox + 15, oy + 23` and `ox + 245, oy + 23`):
 * Each 62x22 weapon swap tab strip has two 31x22 sub-tabs:
 * - Left half (`w = 31`): Weapon Set `I` (`weaponSwapSet = 0`)
 * - Right half (`w = 31`): Weapon Set `II` (`weaponSwapSet = 1`)
 */
export const WEAPON_SWAP_TABS_BOUNDS = {
  left: { x: 400 + 15, y: 60 + 23, w: 62, h: 22 },
  right: { x: 400 + 245, y: 60 + 23, w: 62, h: 22 },
  leftI: { x: 400 + 15, y: 60 + 23, w: 31, h: 22, set: 0 as const },
  leftII: { x: 400 + 46, y: 60 + 23, w: 31, h: 22, set: 1 as const },
  rightI: { x: 400 + 245, y: 60 + 23, w: 31, h: 22, set: 0 as const },
  rightII: { x: 400 + 276, y: 60 + 23, w: 31, h: 22, set: 1 as const },
} as const

export function resolveWeaponSwapTabClick(logicalX: number, logicalY: number): 0 | 1 | null {
  for (const subTab of [
    WEAPON_SWAP_TABS_BOUNDS.leftI,
    WEAPON_SWAP_TABS_BOUNDS.leftII,
    WEAPON_SWAP_TABS_BOUNDS.rightI,
    WEAPON_SWAP_TABS_BOUNDS.rightII,
  ]) {
    if (
      logicalX >= subTab.x &&
      logicalX < subTab.x + subTab.w &&
      logicalY >= subTab.y &&
      logicalY <= subTab.y + subTab.h
    ) {
      return subTab.set
    }
  }
  return null
}

export const INV_CLOSE_BTN_BOUNDS = { x: 400 + 18, y: 60 + 385, w: 32, h: 32 } as const

/**
 * D2Client.dll `0x6fb3cfb0` (`0x6fb3d0df..0x6fb3d132` & `0x6fb3d2a2..0x6fb3d2df`) + `Panel\invchar6.dc6` frames 4..7:
 * - Left gold coin button socket (`Panel\goldcoinbtn.dc6`, 2 frames of 20x18, row 0 transparent):
 *   drawn at `x = ox + 84 = 484`, `y = oy + 391 = 451` (`w = 20, h = 18`), frame 1 and `y + 1` when `[0x6fbcbe7c] != 0`.
 * - Vertical divider bar: `relX = 104..106` (3px wide).
 * - Right gold amount text recess: `relX = 107..196` (`w = 90`), `relY = 392..407` (`h = 16`),
 *   left-aligned in Font16 (`D2Win#10184(1)`) at `textX = W - ox - 0xD4 = ox + 108 = 508`,
 *   baseline `textY = oy + 408 = 468`.
 */
export const INV_GOLD_BTN_BOUNDS = {
  x: 400 + 84,
  y: 60 + 391,
  relX: 84,
  relY: 391,
  w: 20,
  h: 18,
} as const

/** Panel-relative click rect of the inventory gold coin button (inclusive bounds, D2Client inventory panel). */
export const INV_GOLD_BTN_HIT = { relX0: 83, relX1: 103, relY0: 392, relY1: 410 } as const

export const INV_GOLD_BOX_RECESS = {
  x: 400 + 107,
  y: 60 + 392,
  relX: 107,
  relY: 392,
  w: 90,
  h: 16,
  textX: 400 + 108,
  textY: 60 + 408,
} as const

/**
 * Shared panel gold box renderer matching `D2Client.dll 0x6FB3CFB0`:
 * - Mode 0 (Stash, `0x6FB3D137..0x6FB3D2DF`): draws `Panel\goldcoinbtn.dc6` at `(ox + 0x4B, oy + 22 LoD / oy + 218 Classic)`
 *   with pressed frame 1 & `y + 1` when `pressed`, and renders plain `%d` `STAT_GOLDBANK` left-aligned in `font16`
 *   at `(ox + 0xA5, oy + 40 LoD / oy + 236 Classic)`.
 * - Mode 1 (Inventory, `0x6FB3D0DF..0x6FB3D132`): draws `Panel\goldcoinbtn.dc6` at `(ox + 84, oy + 391)`
 *   with pressed frame 1 & `y + 1` when `pressed`, and renders plain `%d` `STAT_GOLD` left-aligned in `font16`
 *   at `(ox + 108, oy + 408)`.
 * - Mode 2 (Vendor / Gamble, `0x6FB3D00E..0x6FB3D0DA`, `0x6FB3D25D..0x6FB3D2A0`): renders `#0xCF3` (`'stash'`)
 *   left-aligned at `(ox + 0x15, oy + 374)` and plain `%d` right-aligned at `(ox + 0xC6, oy + 374)` in `font16`.
 * - Mode 3 (Stash-label-only, `0x6FB3D04F..0x6FB3D05A`, `0x6FB3D280..0x6FB3D2A0`): renders `#0xCF3` only at `(ox + 0x15, oy + 374)` in `font16`.
 */
export function drawPanelGoldBox113c(
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  mode: 0 | 1 | 2 | 3,
  options: {
    readonly ox: number
    readonly oy: number
    readonly gold: number
    readonly goldCoinBtnImg?: HTMLImageElement | null | undefined
    readonly pressed?: boolean | undefined
    readonly expansion?: boolean | undefined
    readonly lang?: 'ENG' | 'CHI' | undefined
  },
): void {
  const amount = String(Math.floor(Math.max(0, options.gold)))
  const pressed = Boolean(options.pressed)
  const frame = pressed ? 1 : 0
  if (mode === 0) {
    const isLod = options.expansion !== false
    const textX = options.ox + 0xa5
    const textY = options.oy + (isLod ? 40 : 236)
    const btnX = options.ox + 0x4b
    const btnY = options.oy + (isLod ? 22 : 218) + (pressed ? 1 : 0)
    font.drawText(ctx, amount, textX, textY, {
      font: 'font16',
      color: 'white',
      align: 'left',
    })
    if (options.goldCoinBtnImg) {
      ctx.drawImage(
        options.goldCoinBtnImg,
        frame * INV_GOLD_BTN_BOUNDS.w,
        0,
        INV_GOLD_BTN_BOUNDS.w,
        INV_GOLD_BTN_BOUNDS.h,
        btnX,
        btnY,
        INV_GOLD_BTN_BOUNDS.w,
        INV_GOLD_BTN_BOUNDS.h,
      )
    }
    return
  }
  if (mode === 1) {
    const textX = options.ox + 108
    const textY = options.oy + 408
    const btnX = options.ox + INV_GOLD_BTN_BOUNDS.relX
    const btnY = options.oy + INV_GOLD_BTN_BOUNDS.relY + (pressed ? 1 : 0)
    font.drawText(ctx, amount, textX, textY, {
      font: 'font16',
      color: 'white',
      align: 'left',
    })
    if (options.goldCoinBtnImg) {
      ctx.drawImage(
        options.goldCoinBtnImg,
        frame * INV_GOLD_BTN_BOUNDS.w,
        0,
        INV_GOLD_BTN_BOUNDS.w,
        INV_GOLD_BTN_BOUNDS.h,
        btnX,
        btnY,
        INV_GOLD_BTN_BOUNDS.w,
        INV_GOLD_BTN_BOUNDS.h,
      )
    }
    return
  }
  const textY = options.oy + 374
  if (mode === 2) {
    font.drawText(ctx, amount, options.ox + 0xc6, textY, {
      font: 'font16',
      color: 'white',
      align: 'right',
    })
  }
  font.drawText(ctx, requireTbl('stash', options.lang ?? 'CHI'), options.ox + 0x15, textY, {
    font: 'font16',
    color: 'white',
    align: 'left',
  })
}

/**
 * Ground Truth (`D2Client.dll` `0x6fb445d0`, `0x6fb44820`, `0x6fb46e66..0x6fb47295`):
 * Computes the top-left grid cell `(col, row)`, bounds check, and footprint overlaps for a held
 * `cursorItem` rendered centered on `(mouseX, mouseY)`.
 *
 * In `D2Client.dll` `0x6fb44820`:
 * - `pxW = invWidth * 28`, `pxH = invHeight * 28` (`0x6fb445d0`).
 * - Even cell dimensions add `px >> 2` (`14 * cells / 2`) before dividing by `gridBoxWidth` (`29`),
 *   then subtract `cells >> 1` (clamped at `0`).
 * - Odd cell dimensions divide directly by `29`, then subtract `cells >> 1` (clamped at `0`).
 * - When `invHeight === rows` (e.g. `1x4` `hst` in `3x4` Cube or `10x4` Inventory), `row` is forced to
 *   `(rows >> 1) - (invHeight >> 1) = 0` regardless of which row the cursor is over.
 */
export function computeCursorItemGridPlacement(
  mouseX: number,
  mouseY: number,
  origin: {
    readonly x: number
    readonly y: number
    readonly cols: number
    readonly rows: number
    readonly cellPx: number
  },
  cursorItem: Pick<UiInventoryItem, 'invWidth' | 'invHeight' | 'code'>,
  placedItems: readonly GridPlacement[],
): CursorItemGridPlacement {
  const { cols, rows, cellPx } = origin
  const rawCol = Math.floor((mouseX - origin.x) / cellPx)
  const rawRow = Math.floor((mouseY - origin.y) / cellPx)
  const directHit =
    placedItems.find(
      (p) =>
        rawCol >= p.col &&
        rawCol < p.col + p.item.invWidth &&
        rawRow >= p.row &&
        rawRow < p.row + p.item.invHeight,
    ) ?? null

  const w = Math.max(1, Math.trunc(cursorItem.invWidth || 1))
  const h = Math.max(1, Math.trunc(cursorItem.invHeight || 1))
  // D2Client.dll 0x6FB44647 -> 0x6FB1E930: query actual DC6 sprite pixel dimensions when available.
  const spriteRect = resolveItemSpriteRect(cursorItem as ResolvableItem, BAKED_UI_MANIFEST.itemRects)
  const pxW = spriteRect && spriteRect.w > 0 ? spriteRect.w : w * 28
  const pxH = spriteRect && spriteRect.h > 0 ? spriteRect.h : h * 28

  let col =
    (w & 1) === 0
      ? Math.floor((mouseX - origin.x + (pxW >> 2)) / cellPx)
      : Math.floor((mouseX - origin.x) / cellPx)
  if (w === cols) col = cols >> 1
  if (w > 1) col = Math.max(0, col - (w >> 1))

  let row =
    (h & 1) === 0
      ? Math.floor((mouseY - origin.y + (pxH >> 2)) / cellPx)
      : Math.floor((mouseY - origin.y) / cellPx)
  if (h === rows) row = rows >> 1
  if (h > 1) row = Math.max(0, row - (h >> 1))

  const inBounds = col >= 0 && row >= 0 && col + w <= cols && row + h <= rows
  const overlaps = inBounds
    ? placedItems.filter((p) => {
        const ox = col < p.col + p.item.invWidth && col + w > p.col
        const oy = row < p.row + p.item.invHeight && row + h > p.row
        return ox && oy
      })
    : []

  return {
    col,
    row,
    rawCol,
    rawRow,
    inBounds,
    overlaps,
    directHit,
  }
}

export function normalizeEquipSlotId(slotId: string): EquipSlotId {
  if (slotId === 'head') return 'helm'
  if (slotId === 'mainHand') return 'weapon1'
  if (slotId === 'offHand') return 'weapon2'
  if (slotId === 'body') return 'armor'
  return slotId as EquipSlotId
}
