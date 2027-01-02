/** Canonical D2Launch `.tbl` string tables and localization lookup helpers. */

import { CLASS_TBL_IDS } from './campfire-layout.ts'
import type { CampfireClassId, FrontendManifestStrings } from './types.ts'
import {
  getTblLang,
  hasExplicitLangContext,
  lookupTbl,
  requireTbl,
} from '../../i18n/lang.ts'

/**
 * Canonical 1.13c `.tbl` string table entries (`string.tbl`, `patchstring.tbl`, `expansionstring.tbl`)
 * referenced by `D2Launch.dll` and `D2Multi.dll` numeric indices when `manifest.strings` is not explicitly passed.
 */
const CANONICAL_D2LAUNCH_TBL_BY_ID: Readonly<Record<number, string>> = {
  4007: 'Barbarian',
  4008: 'Paladin',
  4009: 'Necromancer',
  4010: 'Sorceress',
  4011: 'Amazon',
  4012: 'Druid',
  4013: 'Assassin',
  4057: 'Level',
  5017: 'Level %d',
  5098: 'Congratulations!',
  5099: 'You Have Vanquished Diablo',
  5100: 'Will Henceforth Be Known As',
  5101: 'EXIT',
  5102: 'OK',
  5103: 'CANCEL',
  5150: 'CREATE GAME',
  5151: 'JOIN GAME',
  5163: 'Are you sure that you want to delete this character? Take note: this will delete all versions of this Character.',
  5166: 'YES',
  5167: 'NO',
  5171: 'Connecting to Battle.net',
  5172: 'Querying gateway',
  5173: 'Connecting to the fastest server',
  5174: 'Accessing your account',
  5175: 'Checking versions',
  5176: 'Verifying CD-key',
  5177: 'Getting player profile',
  5180: 'Terms of Use',
  5181: 'AGREE',
  5182: 'DISAGREE',
  5204: 'Battle.net Log In',
  5205: "To use an existing Battle.net account, enter the information below and click 'Log In'. Otherwise, click 'Create New Account'.",
  5216: 'Account name must be at least 2 characters.',
  5217: "Account name can't be more than 15 characters.",
  5218: "Passwords don't match.",
  5219: 'Password must be at least 2 characters.',
  5220: "Password can't be more than 15 characters.",
  5221: 'CREATE NEW ACCOUNT',
  5222: 'Create Battle.net Account',
  5223: 'Enter the Name and Password for your new battle.net account.',
  5224: 'Account Name',
  5225: 'Password',
  5226: 'Verify Password',
  5227: 'PLEASE READ',
  5228: 'Please note that inactive accounts are deleted at regular times. If you create a new account, you must be logged into Battle.net long enough - either in one session, or spread over several - to have accumulated 2 hours of time within the first 48 hours.',
  5229: 'After that, your account becomes permanent so long as you continue to log into this account once every 90 days.',
  5230: 'PLEASE WRITE DOWN YOUR PASSWORD. BLIZZARD DOES NOT HAVE ACCESS TO PASSWORDS, AND CANNOT FIND OR REPLACE FORGOTTEN PASSWORDS.',
  5231: 'User names must be at least two characters in length. Please try again with a different name.',
  5232: 'Your user name contained one or more illegal characters.',
  5233: 'Your user name contained one or more disallowed words.',
  5234: 'Your previous account creation request is still being processed. Please wait a few moments and try logging in with the account you just created.',
  5235: 'Your name did not have enough alpha-numeric characters in it.',
  5236: 'Your name contained too many adjacent punctuation characters in it.',
  5237: 'Your name contained too many punctuation characters in it.',
  5238: 'The passwords you have typed do not match. Please enter the same password twice.',
  5239: 'An account already exists with the name you have chosen.  Please try again with a different name.',
  5249: 'Unable to Create Account',
  5269: 'Game Name',
  5271: 'Password',
  5275: 'Game Name Players',
  5303: 'WARNING: Once a Hardcore character dies, it cannot be played again. Are you sure you wish to create a Hardcore character?',
  5334: 'Gem Activated',
  5335: 'Gem Deactivated',
  5336: 'Perfect Gem Activated',
  10016: 'HELL',
  10017: 'NIGHTMARE',
  10018: 'NORMAL',
  10019: 'SELECT DIFFICULTY',
  10834: 'Verify Password',
  11127: 'PLEASE WRITE DOWN YOUR PASSWORD.',
  11132: 'Expires Today',
  11133: 'Expires in %d days',
  11134: 'Character Expired',
  22731: 'EXPANSION CHARACTER',
  22734: 'Warning:  Once you convert a character to expansion, you cannot play it in original Diablo II games.',
  22736: 'Are you sure you wish to continue?',
}

const CANONICAL_D2LAUNCH_CHI_TBL_BY_ID: Readonly<Record<number, string>> = {
  4007: '野蠻人',
  4008: '聖騎士',
  4009: '死靈法師',
  4010: '法師',
  4011: '亞馬遜',
  4012: '德魯伊',
  4013: '刺客',
  4057: '等級',
  5017: '等級%d',
  5101: '離開',
  5102: '好',
  5103: '取消',
  5150: '創造遊戲',
  5151: '加入遊戲',
  5163: '你確定真的要刪除這個人物嗎？注意：這會刪除掉這個人物的所有版本。',
  5166: '是',
  5167: '否',
  5171: '連接到Battle.net',
  5172: '查詢通訊閘',
  5173: '連接到最快速的伺服器',
  5174: '存取你的帳戶',
  5175: '檢查版本',
  5176: '查驗光碟密碼',
  5177: '取得玩者資料',
  5180: '使用宣告',
  5181: '同意',
  5182: '不同意',
  5204: 'Battle.net登錄',
  5205: '要使用一個現存的Battle.net帳戶，輸入以下的資料並點選「登錄」。否則請點選「創造新帳戶」。',
  5216: '帳戶名稱至少要輸入二個字。',
  5217: '帳戶名稱不能超過15個字母。',
  5218: '密碼不符。',
  5219: '密碼必須至少二個字。',
  5220: '密碼無法超過15個字母。',
  5221: '創造新帳戶',
  5222: '創造Battle.net帳戶',
  5223: '請為你的battle.net新帳戶輸入一個名字和密碼。',
  5224: '帳戶名稱',
  5225: '密碼',
  5226: '核對密碼',
  5227: '請閱讀',
  5228: '請注意，未啟用的帳戶在一定的時間之後會自動刪除。如果你創造了一個新帳戶，你必須登錄到Battle.net一段較長的時間-看你是要一次達到或是分為幾次-在48小時之內最少在Battle.Net上面待2小時。',
  5229: '在這之後，你的帳戶就會變成永久性帳戶；只要在90天以內的時間登錄一次，就可以保有這個帳戶中的資料。',
  5230: '請寫下你的密碼。BLIZZARD無法存取你的密碼，而且無法為你找回或置換掉你忘掉的密碼。',
  5231: '使用者名稱至少要二個字。請試試不同的名字。',
  5232: '你的使用者名稱包括了一個或一個以上的非法字元。',
  5233: '你的使用者名稱包括了一個或一個以上的禁用文字。',
  5234: '你上一次申請帳戶的動作仍在持續之中。請等一下並試用利用你剛剛開創的帳戶登錄。',
  5235: '你的姓名中並沒有足夠的字母與數字。',
  5236: '你的姓名中包括太多鄰近的標點符號。',
  5237: '你的名字包括了太多的標點符號。',
  5238: '你所輸入的密碼不符，請輸入相同的密碼二次。',
  5239: '你所選擇的名字已經有其他的帳戶使用了。請再試一次，並輸入不同的名字。',
  5249: '無法創造帳戶',
  5269: '遊戲名稱',
  5271: '密碼',
  5275: '遊戲名稱 玩者',
  5303: '警告：如果你的專家級人物死亡，就無法再次使用這個人物。你確定要創造的是專家級人物嗎？',
  5334: '寶石啟用',
  5335: '寶石停用',
  5336: '完美的寶石啟用',
  10016: '地獄',
  10017: '惡夢',
  10018: '普通',
  10019: '選擇困難度',
  10834: '核對密碼',
  11127: '請寫下你的密碼。',
  11132: '今日失效',
  11133: '在 %d 天內失效',
  11134: '人物失效',
  22731: '資料片人物',
  22734: '警告：當你轉換了你的人物之後，這個人物就只能出現在資料片中。',
  22736: '你確定要繼續嗎？',
}

const DEFAULT_CHI_TERMS_OF_USE_TEXT = [
  'BATTLE.NET 使用宣告協議',
  '',
  'BATTLE.NET 服務係根據本使用宣告協議（「協議」）之條款與條件，以及 BLIZZARD ENTERTAINMENT（「BLIZZARD」）不定期發佈之任何營運規則或政策提供予您使用。',
  '',
  '請仔細閱讀以下條款與條件。點選下方的「同意」按鈕，即表示您已閱讀、理解並同意受本協議條款與條件之約束。',
  '',
  '1. 服務使用之有限授權',
  '在您同意並持續遵守本協議之前提下，Blizzard 特此授予您（且您特此接受）一項有限、非獨佔、不可轉讓之授權，僅供您個人非商業娛樂目的存取並使用 Battle.net 服務。',
  '',
  '2. 額外授權限制',
  '在任何情況下，您同意不會進行以下行為：',
  '(a) 使用作弊程式、自動化軟體（機器人）、駭客程式、修改器或任何其他未經授權之第三方軟體來修改 Battle.net 服務或遊戲體驗；',
  '(b) 將本遊戲或其任何部分（包括但不限於本服務）用於任何商業用途；',
  '(c) 修改或導致修改屬於本遊戲或本服務一部分之任何檔案；',
  '(d) 協助、建立或維持任何未經授權之遊戲或服務連線。',
  '',
  '3. 帳戶安全與行為準則',
  '在 Battle.net 創造帳戶時，您必須選擇帳戶名稱與密碼。您有責任維護密碼之機密性，並對您帳戶下發生之所有活動負完全責任。在使用 Battle.net 服務期間，請遵守公平競爭原則並尊重其他玩者。',
  '',
  '4. 帳戶失效與終止',
  '若 Battle.net 帳戶與人物長期未啟用，將會定期失效。超過九十（90）天未登錄之帳戶可能會被自動刪除。',
  '',
  '點選下方「同意」，即表示您確認已完整閱讀並接受本 BATTLE.NET 使用宣告協議。',
].join('\n')

export const CANONICAL_FRONTEND_STRINGS_CHI: FrontendManifestStrings = {
  singlePlayer: '單一玩者',
  battleNet: 'BATTLE.NET',
  otherMultiplayer: '其他多人連線',
  exitDiablo2: '離開暗黑破壞神II',
  credits: '製作群',
  cinematics: '動畫片斷',
  gatewayPrefix: '閘道：',
  connectingToBattleNet: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5171]!,
  queryingGateway: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5172]!,
  connectingToFastest: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5173]!,
  accessingAccount: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5174]!,
  checkingVersions: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5175]!,
  verifyingCdKey: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5176]!,
  gettingPlayerProfile: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5177]!,
  loginTitle: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5204]!,
  bnetLoginTitle: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5204]!,
  loginInstruction: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5205]!,
  bnetLoginInstruction: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5205]!,
  accountName: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5224]!,
  password: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5225]!,
  verifyPassword: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[10834]!,
  logIn: '登錄',
  accountSettings: '帳號設定',
  createNewAccount: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5221]!,
  createBnetAccountTitle: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5222]!,
  exit: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5101]!,
  ok: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5102]!,
  cancel: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5103]!,
  createAccountInstruction: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5223]!,
  termsOfUseTitle: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5180]!,
  agree: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5181]!,
  disagree: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5182]!,
  dontAgree: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5182]!,
  pleaseReadTitle: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5227]!,
  pleaseReadPara1: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5228]!,
  pleaseReadPara2: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5229]!,
  pleaseReadPara3: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5230]!,
  errAccountTooShort: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5216]!,
  errAccountTooLong: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5217]!,
  errPasswordMismatch: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5218]!,
  errPasswordTooShort: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5219]!,
  errPasswordTooLong: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5220]!,
  errAccountDisallowed: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5231]!,
  errAccountInvalidChars: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5232]!,
  errAccountBannedWord: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5233]!,
  errAccountStillProcessing: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5234]!,
  errAccountNotEnoughAlphanum: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5235]!,
  errAccountAdjacentPunct: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5236]!,
  errAccountTooManyPunct: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5237]!,
  errAccountExistsSuggest: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5238]!,
  errAccountAlreadyExists: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5239]!,
  unableToCreateAccount: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5249]!,
  termsOfUseText: DEFAULT_CHI_TERMS_OF_USE_TEXT,
  levelLabel: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4057]!,
  levelFormat: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5017]!,
  expiresToday: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[11132]!,
  expiresInDays: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[11133]!,
  characterExpired: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[11134]!,
  gemActivated: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5334]!,
  gemDeactivated: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5335]!,
  perfectGemActivated: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5336]!,
  '4007': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4007]!,
  '4008': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4008]!,
  '4009': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4009]!,
  '4010': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4010]!,
  '4011': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4011]!,
  '4012': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4012]!,
  '4013': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4013]!,
  '4057': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4057]!,
  '5017': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5017]!,
  '5101': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5101]!,
  '5102': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5102]!,
  '5103': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5103]!,
  '5150': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5150]!,
  '5151': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5151]!,
  '5163': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5163]!,
  '5166': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5166]!,
  '5167': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5167]!,
  '5171': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5171]!,
  '5172': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5172]!,
  '5173': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5173]!,
  '5174': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5174]!,
  '5175': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5175]!,
  '5176': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5176]!,
  '5177': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5177]!,
  '5180': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5180]!,
  '5181': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5181]!,
  '5182': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5182]!,
  '5204': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5204]!,
  '5205': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5205]!,
  '5216': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5216]!,
  '5217': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5217]!,
  '5218': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5218]!,
  '5219': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5219]!,
  '5220': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5220]!,
  '5221': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5221]!,
  '5222': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5222]!,
  '5223': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5223]!,
  '5224': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5224]!,
  '5225': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5225]!,
  '5226': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5226]!,
  '5227': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5227]!,
  '5228': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5228]!,
  '5229': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5229]!,
  '5230': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5230]!,
  '5231': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5231]!,
  '5232': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5232]!,
  '5233': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5233]!,
  '5234': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5234]!,
  '5235': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5235]!,
  '5236': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5236]!,
  '5237': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5237]!,
  '5238': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5238]!,
  '5239': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5239]!,
  '5249': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5249]!,
  '5269': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5269]!,
  '5271': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5271]!,
  '5275': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5275]!,
  '5303': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5303]!,
  '5334': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5334]!,
  '5335': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5335]!,
  '5336': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5336]!,
  '10834': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[10834]!,
  '11127': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[11127]!,
  '11132': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[11132]!,
  '11133': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[11133]!,
  '11134': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[11134]!,
  '22731': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[22731]!,
  '22734': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[22734]!,
  '22736': CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[22736]!,
  chooseClassTitle: '選擇英雄的職業',
  characterName: '人物名稱',
  expansionCharacter: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[22731]!,
  hardcore: '專家級',
  ladderCharacter: '天梯人物',
  selectCharacterTitle: '選擇人物',
  createNewCharacter: '創造新人物',
  convertToExpansion: '轉換為資料片人物',
  deleteCharacter: '刪除人物',
  confirmDelete: '確認刪除',
  classes: {
    am: {
      name: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4011]!,
      desc: '精於用矛和弓箭，她是個極為多才多藝的戰士。',
    },
    as: {
      name: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4013]!,
      desc: '精通武學藝術，她的心智與身體就是致命的武器。',
    },
    ne: {
      name: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4009]!,
      desc: '召喚不死的僕從，並利用他的專長將敵人詛咒致死。',
    },
    ba: {
      name: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4007]!,
      desc: '他在近距離作戰和武器的專精程度無與倫比。',
    },
    pa: {
      name: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4008]!,
      desc: '他是天生的隊長，聖者，也是受到祝福的戰士。',
    },
    so: {
      name: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4010]!,
      desc: '她專精於元素方面的魔法-火焰、閃電、冰凍。',
    },
    dz: {
      name: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[4012]!,
      desc: '掌控自然的力量，他能召喚野獸與狂暴的風暴助戰。',
    },
  },
  lobby: {
    send: '發送',
    whisper: '耳語',
    help: '求助',
    squelch: '緘默',
    unsquelch: '解除緘默',
    emote: '行動',
    create: '開創',
    join: '加入',
    ladder: '天梯',
    channel: '頻道',
    quit: '結束',
    createGameTitle: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5150]!,
    joinGameTitle: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5151]!,
    joinGameBtn: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5151]!,
    joinGameListHeader: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5275]!,
    gameName: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5269]!,
    gamePassword: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5271]!,
    gameDescription: '遊戲說明',
    maxPlayers: '最多加入人數',
    charDifference: '人物差別',
    selectDifficulty: '選擇困難度',
    normal: '普通',
    nightmare: '惡夢',
    hell: '地獄',
    createGameBtn: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5150]!,
    gemActivated: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5334]!,
    gemDeactivated: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5335]!,
    perfectGemActivated: CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[5336]!,
  },
}

export function isChiFrontendActive(): boolean {
  return hasExplicitLangContext() && getTblLang() === 'CHI'
}

/**
 * Resolve a `.tbl` string by its numeric `tblId` (or optional semantic `keyFallback`) from `strings`
 * when provided, or from the canonical `.tbl` dictionary / `requireTbl`.
 * Throws an explicit Error if the string is missing — never falls back to hardcoded English literals.
 */
export function resolveStringByTblId(
  strings: Readonly<Record<string, unknown>> | undefined,
  tblId: number,
  keyFallback?: string,
): string {
  if (isChiFrontendActive()) {
    const chiById = CANONICAL_D2LAUNCH_CHI_TBL_BY_ID[tblId]
    if (typeof chiById === 'string' && chiById.length > 0) return chiById
    if (keyFallback) {
      const chiByKey = CANONICAL_FRONTEND_STRINGS_CHI[keyFallback]
      if (typeof chiByKey === 'string' && chiByKey.length > 0) return chiByKey
      if (keyFallback.includes('.')) {
        const [ns, subKey] = keyFallback.split('.', 2)
        const nsObj = ns ? CANONICAL_FRONTEND_STRINGS_CHI[ns] : undefined
        if (nsObj && typeof nsObj === 'object' && subKey) {
          const nested = (nsObj as Record<string, unknown>)[subKey]
          if (typeof nested === 'string' && nested.length > 0) return nested
        }
      }
    }
    const fromChiTbl =
      lookupTbl(String(tblId), 'CHI') ??
      (keyFallback ? lookupTbl(keyFallback, 'CHI') : undefined)
    if (fromChiTbl !== undefined) return fromChiTbl
  }
  if (strings) {
    const byId = strings[String(tblId)]
    if (typeof byId === 'string' && byId.length > 0) return byId
    if (keyFallback) {
      const byKey = strings[keyFallback]
      if (typeof byKey === 'string' && byKey.length > 0) return byKey
      if (keyFallback.includes('.')) {
        const [ns, subKey] = keyFallback.split('.', 2)
        const nsObj = ns ? strings[ns] : undefined
        if (nsObj && typeof nsObj === 'object' && subKey) {
          const nested = (nsObj as Record<string, unknown>)[subKey]
          if (typeof nested === 'string' && nested.length > 0) return nested
        }
      }
    }
  }
  const lang = getTblLang()
  const fromTbl =
    lookupTbl(String(tblId), lang) ??
    (keyFallback ? lookupTbl(keyFallback, lang) : undefined) ??
    CANONICAL_D2LAUNCH_TBL_BY_ID[tblId]
  if (fromTbl !== undefined) return fromTbl
  if (strings) {
    throw new Error(
      `Missing required .tbl string #${tblId}${keyFallback ? ` (${keyFallback})` : ''} in manifest strings`,
    )
  }
  return requireTbl(String(tblId), lang)
}

/**
 * Resolve localized class name via `.tbl` `4007..4013` (`CLASS_TBL_IDS`).
 */
export function resolveClassNameByTbl(
  classId: CampfireClassId,
  strings?: Readonly<Record<string, unknown>>,
): string {
  const tblId = CLASS_TBL_IDS[classId]
  return resolveStringByTblId(strings, tblId)
}

/**
 * Format localized `"Level %d <ClassName>"` via `.tbl` `5017` (`"Level %d"`) and `4007..4013`.
 */
export function formatCharacterLevelAndClass(
  level: number,
  classId: CampfireClassId,
  strings?: Readonly<Record<string, unknown>>,
): string {
  const levelPattern = resolveStringByTblId(strings, 5017)
  const levelText = levelPattern.includes('%d')
    ? levelPattern.replace('%d', String(level))
    : `${levelPattern} ${level}`
  const className = resolveClassNameByTbl(classId, strings)
  return `${levelText} ${className}`
}
