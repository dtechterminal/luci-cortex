/* second acceptance test, run in a network namespace (run2.sh) */
#include "acc_body.h"
int main(int c,char**v){ring_cap=4096;ring_mask=4095;ring=calloc(4096,sizeof*ring);geoip_load(&geoip_v4,v[1]);geoip_load(&geoip_v6,v[2]);dns_init(2048,4096);
 int s=socket(AF_INET,SOCK_DGRAM,0);struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(8888)};inet_pton(AF_INET,"192.0.2.9",&a.sin_addr);for(int i=0;i<3;i++)sendto(s,"x",1,0,(void*)&a,sizeof a);usleep(200000);
 const char*o=call(handle_live,0,0);OK(total(o)==1,"live sees the connection (%u)",total(o));OK(!strstr(o," start="),"live: no start time when the recorder did not see the start");
 track_cap=4096;track_mask=4095;track_tbl=calloc(4096,sizeof*track_tbl);record_mode=MODE_ALL;ct_dump();sleep(1);o=call(handle_live,0,0);OK(!strstr(o," start=")&&strstr(o," before="),"live: only before when it began, for one that the recorder found");OK(!strstr(o," end="),"live: a running connection has no end time");printf("%s",o);
 ring_head=ring_count=0;for(int i=0;i<4096;i++)add(50,0,i>>8,i,443,0);o=call(handle_counts,0,0);unsigned sum=0;const char*p=strstr(o,"50.0."),*e=p?strchr(p,'\n'):0;while(p&&p<e){p=strchr(p,'=');if(!p||p>e)break;sum+=atoi(++p);}OK(sum==4096,"counts: destinations add up to all 4096 flows: %u",sum);
 OK(total(call(handle_query,"src","192.168.1.10,192.168.1.11"))==4096,"query with a list of addresses returns %u, want 4096",total(out));
 printf("%d failed\n",bad);return bad?1:0;}
