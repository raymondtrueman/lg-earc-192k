
#define assert(v) do{if(!(v))bad=__LINE__;}while(0)
static int bad;
typedef unsigned int u32;
#define TARGET_O20N_ADEC_ES
#define TARGET_ARC_FMT_WORDS 3
#define VA_HAL_RATE &rate
#define VA_HAL_NONPCM &non
#define VA_HAL_CH &channels
#define VA_ARC_ES_FLAG &es
#define VA_ARC_FMT fmt
#define VA_ARC_UID &arc
#define VA_HAL_CS2 &cs
#define VA_SET_MUTE mute
#define VA_SET_ON on
#define VA_SET_FMT pair
#define VA_SET_CHAN pair
#define VA_IMC_CMD cmd
#define VA_IMC_PARAM param
#define AIMC_CMD_STOP 1
#define AIMC_CMD_START 2
#define ARC_CMD_ES_OUT 3
#define ARC_CMD_BYTE0_MODE 4
#define ARC_CMD_OUT_FORMAT 5
typedef void (*u32_fn)(u32);
typedef void (*u32x2_fn)(u32,u32);
typedef int (*imc_cmd_fn)(u32,u32);
typedef int (*imc_param_fn)(u32,u32,u32,void*);
static u32 rate=192000,non=1,channels=8,es=1,fmt[3],arc,cs,saved=1,saved_hdmi_port=4,saved_hdmi_uid=8,saved_arc_uid=9,orig_hdmi_ch=8,orig_ch=2,orig_es_flag=0,orig_arc_fmt[3],orig_nonpcm=0,orig_rate=48000,orig_acmod=0;
static int hd,hal,dh,da,m,fail;
void mute(u32 v){m=v;hal++;}
void on(u32 v){hal++;}
void pair(u32 a,u32 b){hal++;}
int cmd(u32 a,u32 b){assert(b==9 && arc==9);da++;return 0;}
int param(u32 a,u32 b,u32 c,void*d){assert(arc==9);da++;return 0;}
int find_active_hdmi_decoder(u32 *port,u32 *uid,u32 *ch){*port=4;*uid=hd?8:11;*ch=8;return 1;}
int restore_hdmi_pcm(u32 a,u32 b,u32 c){assert(hd);dh++;return fail;}
int restore_arc_state(u32 a,u32 b,u32 c,u32*d){assert(arc==9);da++;return 0;}
#include "gx-cleanup-body.h"


#ifdef _WIN32
int dll_entry(void){return 1;}
__declspec(dllexport) int runtest(void)
#else
int main(void)
#endif
{
for(int mask=0;mask<32;mask++){
 hd=mask&1;arc=mask&2?9:12;cs=mask&4?1<<18:0;fail=mask&8;non=es=(mask&16)?0:1;
 hal=dh=da=m=0;cleanup_module();
 assert(!!dh==(hd && non));assert(!!da==(arc==9 && non));
 assert(!!hal==((hd || arc==9)&&non));
 if(hal)assert(m==((hd && fail)||cs));
}
return bad;
}
